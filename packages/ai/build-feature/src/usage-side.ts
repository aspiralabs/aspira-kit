// Late Agent usage (KIT-93). A step (or fix) subagent cannot see its own token count: only the parent's
// Agent tool reports it, in the task notification, which often arrives after the driver has read the
// step's report. So whenever an Agent notification arrives, the orchestrating session writes the Agent
// tool's numbers to a side file keyed by the run and the stage nonce, `<state dir>/usage/<nonce>.json`
// (`build-feature.sh usage`, writeSideUsage), never holding the run for it. A later final notification
// replaces an interim one; an interim one never replaces a final one. The driver merges the side files
// into the steps of the run they name at the summary and telemetry stages (mergeSideUsage), so a report
// read before its usage arrived still ends with that usage in the Build Summary and the telemetry.
//
// Usage is the run's own (guardUsage): a step's figure that equals an earlier run's same step to the
// token and the millisecond, or reports more wall time than the step had, is not this run's and is kept
// out (gap 'stale'); a step's own total equal to the sum of its subagents' is flagged double-counted, and
// the telemetry counts the subagents once.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { RunState, StepRecord, Usage } from '#build-feature/run-state.ts'

/**
 * KIT-93: how a step or fix subagent reports usage. The numbers come from the Agent tool's <usage> block
 * verbatim; a step subagent cannot see its own count (the session that launched it records it in the
 * usage side file), so its own figure is never a sum or an estimate.
 */
export const USAGE_COPY_RULE = 'Copy each subagent\'s numbers verbatim from the <usage> block its Agent call returned (total_tokens as totalTokens, tool_uses as toolUses, duration_ms as wallMs). A number the block does not give is null, never an estimate, a rounding or a guess, and never 0 for a time you did not measure. You cannot see your own token count: leave your own tokens and wallMs null rather than adding up your subagents\' numbers; the session that launched you records them from its Agent tool.'

const count = z.number().int().nonnegative()

/** The Agent tool's numbers for one subagent, as its notification's <usage> block gives them; a missing value is null, never an estimate. */
export const sideUsageSchema = z.object({
  runId: z.string().min(1),
  nonce: z.string().min(1),
  /** false: an interim notification (the subagent still waits on its own background work); a final one replaces it. */
  final: z.boolean(),
  writtenAt: z.string().min(1),
  tokens: count.nullable(),
  wallMs: count.nullable(),
  toolUses: count.nullable().optional(),
  model: z.string().min(1).nullable().optional(),
})
export type SideUsage = z.infer<typeof sideUsageSchema>

/** Where the side file of the stage with this nonce lives. */
export const sideUsageFile = (dir: string, nonce: string): string => join(dir, 'usage', `${nonce}.json`)

/** The side file's entry, or null when there is none or it is not one. */
export async function readSideUsage(file: string): Promise<SideUsage | null> {
  const text = await readFile(file, 'utf8').catch(() => null)
  if (text === null) return null
  try {
    const parsed = sideUsageSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Write one notification's numbers. A final entry replaces whatever is there; an interim one replaces
 * only another interim one (never a final), and a file another run wrote is never replaced.
 */
export async function writeSideUsage(file: string, entry: SideUsage): Promise<{ written: boolean; reason?: string }> {
  const parsed = sideUsageSchema.parse(entry)
  const existing = await readSideUsage(file)
  if (existing !== null && existing.runId !== parsed.runId) return { written: false, reason: `${file} belongs to run ${existing.runId}, not ${parsed.runId}` }
  if (existing !== null && existing.final && !parsed.final) return { written: false, reason: 'a final notification is already recorded; an interim one never replaces it' }
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`)
  await rename(temp, file)
  return { written: true }
}

/** The milliseconds a step had: from its stage being printed to its report being read. */
const intervalMs = (record: Pick<StepRecord, 'startedAt' | 'endedAt'>): number | null => {
  const ms = Date.parse(record.endedAt) - Date.parse(record.startedAt)
  return Number.isFinite(ms) && ms >= 0 ? ms : null
}

/** Slack for clocks and the report's own write: a subagent's wall time is never more than its step's interval plus this. */
const WALL_SLACK_MS = 60_000

/**
 * The usage a step keeps once checked against the run (KIT-93):
 * - a figure equal, tokens and wall time both, to an earlier run's record of the same step is a copy, not this run's: kept out (gap 'stale');
 * - a wall time longer than the step's own interval cannot be this run's: kept out (gap 'stale');
 * - a total equal to the sum of two or more subagents' totals is the seats counted again: flagged `doubleCounted`.
 * The subagents a report lists are kept either way.
 */
export function guardUsage(record: Pick<StepRecord, 'step' | 'runId' | 'startedAt' | 'endedAt' | 'usage'>, earlier: readonly Pick<StepRecord, 'step' | 'runId' | 'usage'>[]): Usage {
  const usage = record.usage
  if (usage === null || usage.tokens === null) return usage
  const copied = earlier.some((other) => other.step === record.step && other.runId !== record.runId && other.usage !== null && other.usage.tokens === usage.tokens && other.usage.wallMs === usage.wallMs && usage.wallMs !== null)
  const interval = intervalMs(record)
  const tooLong = usage.wallMs !== null && interval !== null && usage.wallMs > interval + WALL_SLACK_MS
  if (copied || tooLong) {
    const { inputTokens: _input, outputTokens: _output, toolUses: _tools, model: _model, doubleCounted: _double, ...rest } = usage
    return { ...rest, tokens: null, wallMs: null, gap: 'stale' }
  }
  const seats = usage.subagents ?? []
  const seatTotals = seats.map((seat) => seat.totalTokens)
  const summed = seats.length >= 2 && seatTotals.every((total) => total !== undefined) ? seatTotals.reduce<number>((sum, total) => sum + (total ?? 0), 0) : null
  if (summed !== null && summed > 0 && summed === usage.tokens) return { ...usage, doubleCounted: true }
  const { doubleCounted: _double, ...clean } = usage
  return clean
}

/** A step's usage with a side file's numbers: the Agent tool's figure for the subagent itself wins, the report's subagents stay. */
function withSide(usage: Usage, side: SideUsage): Usage {
  const base: NonNullable<Usage> = usage ?? { tokens: null, wallMs: null }
  const { gap: _gap, ...rest } = base
  return {
    ...rest,
    tokens: side.tokens ?? (base.gap === undefined ? base.tokens : null),
    wallMs: side.wallMs ?? (base.gap === undefined ? base.wallMs : null),
    ...(side.toolUses === null || side.toolUses === undefined ? {} : { toolUses: side.toolUses }),
    ...(side.model === null || side.model === undefined ? {} : { model: side.model }),
  }
}

/**
 * The run state with every side file merged into the step it names (KIT-93): only into the record with
 * that nonce and the side file's run id, so one run's usage never lands on another's step. Each step is
 * then checked by guardUsage against the steps recorded before it. Never throws.
 */
export async function mergeSideUsage(state: RunState, dir: string): Promise<RunState> {
  const steps: StepRecord[] = []
  for (const record of state.steps) {
    let usage = record.usage
    if (record.nonce !== undefined) {
      const side = await readSideUsage(sideUsageFile(dir, record.nonce)).catch(() => null)
      if (side !== null && side.runId === record.runId && side.nonce === record.nonce) usage = withSide(record.usage, side)
    }
    steps.push({ ...record, usage: guardUsage({ ...record, usage }, steps) })
  }
  return { ...state, steps }
}
