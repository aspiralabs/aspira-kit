// KIT-93: late Agent usage. NOM-44's Build Summary listed spec-writer, planner, code-analyzer, fix and the
// second pr-reviewer as "not reported" (their Agent notifications arrived after the driver read the reports),
// and NOM-11's listed the fix step twice with one run's numbers. The orchestrating session now records each
// Agent notification in a side file keyed by run and nonce, which the driver merges at the summary and
// telemetry stages, per run, with copies and double counting kept out.

import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { RunState, StepRecord } from '#build-feature/run-state.ts'
import { guardUsage, mergeSideUsage, readSideUsage, sideUsageFile, writeSideUsage, type SideUsage } from '#build-feature/usage-side.ts'

const temps: string[] = []
afterAll(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function stateDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'build-feature-usage-')))
  temps.push(dir)
  return dir
}

const side = (overrides: Partial<SideUsage> = {}): SideUsage => ({ runId: 'run-2', nonce: 'n-fix', final: true, writtenAt: '2026-12-03T19:50:00.000Z', tokens: 97_422, wallMs: 252_000, toolUses: 41, model: null, ...overrides })
const step = (overrides: Partial<StepRecord> = {}): StepRecord => ({ step: 'fix', runId: 'run-2', command: 'fix subagent for review 1', status: 'complete', startedAt: '2026-12-03T19:44:00.000Z', endedAt: '2026-12-03T19:49:00.000Z', usage: null, nonce: 'n-fix', ...overrides })
const state = (steps: StepRecord[]): RunState => ({ steps }) as unknown as RunState

describe('the usage side file (KIT-93)', () => {
  it('keeps the final numbers when an interim notification comes first, and never lets a later interim one replace them', async () => {
    const file = sideUsageFile(await stateDir(), 'n-impl')
    expect(await writeSideUsage(file, side({ nonce: 'n-impl', final: false, tokens: 400_000, wallMs: 600_000 }))).toEqual({ written: true })
    expect(await writeSideUsage(file, side({ nonce: 'n-impl', final: true, tokens: 1_105_687, wallMs: 612_000 }))).toEqual({ written: true })
    expect((await writeSideUsage(file, side({ nonce: 'n-impl', final: false, tokens: 1 }))).written).toBe(false)
    expect(await readSideUsage(file)).toMatchObject({ final: true, tokens: 1_105_687, wallMs: 612_000 })
  })

  it('never replaces a file another run wrote', async () => {
    const file = sideUsageFile(await stateDir(), 'n-fix')
    await writeSideUsage(file, side({ runId: 'run-1' }))
    expect((await writeSideUsage(file, side({ runId: 'run-2', tokens: 5 }))).written).toBe(false)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ runId: 'run-1', tokens: 97_422 })
  })

  it('merges a side file into the step whose report was read before it arrived, leaving the report\'s subagents', async () => {
    const dir = await stateDir()
    const read = step({ step: 'implementor', nonce: 'n-impl', startedAt: '2026-12-03T18:54:00.000Z', endedAt: '2026-12-03T19:04:30.000Z', usage: { tokens: null, wallMs: null, subagents: [{ totalTokens: 300_000, wallMs: 200_000 }] } })
    await writeSideUsage(sideUsageFile(dir, 'n-impl'), side({ nonce: 'n-impl', runId: 'run-2', tokens: 1_200_000, wallMs: 612_000 }))
    const merged = await mergeSideUsage(state([read]), dir)
    expect(merged.steps[0]!.usage).toMatchObject({ tokens: 1_200_000, wallMs: 612_000, toolUses: 41, subagents: [{ totalTokens: 300_000 }] })
  })

  it('merges a side file only into the run it names: an earlier run\'s same step is never copied onto a later one', async () => {
    const dir = await stateDir()
    await writeSideUsage(sideUsageFile(dir, 'n-1'), side({ runId: 'run-1', nonce: 'n-1' }))
    // run-2's fix step has the nonce n-1 by mistake (as a session copying an old stage would): run-1's file is not its own.
    const merged = await mergeSideUsage(state([step({ runId: 'run-1', nonce: 'n-1', startedAt: '2026-12-03T19:14:50.000Z', endedAt: '2026-12-03T19:20:00.000Z' }), step({ runId: 'run-2', nonce: 'n-1', startedAt: '2026-12-03T19:44:00.000Z', endedAt: '2026-12-03T19:44:24.000Z' })]), dir)
    expect(merged.steps.map((record) => record.usage?.tokens ?? null)).toEqual([97_422, null])
  })
})

describe('guardUsage (KIT-93)', () => {
  const first = step({ runId: 'run-1', startedAt: '2026-12-03T19:14:50.000Z', endedAt: '2026-12-03T19:20:00.000Z', usage: { tokens: 97_422, wallMs: 252_000 } })

  it('keeps out a later run\'s figure equal to an earlier run\'s same step (NOM-11: fix listed twice with 97,422 tokens, 4m12s)', () => {
    const later = step({ runId: 'run-2', startedAt: '2026-12-03T19:44:00.000Z', endedAt: '2026-12-03T19:49:00.000Z', usage: { tokens: 97_422, wallMs: 252_000 } })
    expect(guardUsage(later, [first])).toMatchObject({ tokens: null, wallMs: null, gap: 'stale' })
    expect(guardUsage(first, [])).toMatchObject({ tokens: 97_422, wallMs: 252_000 })
  })

  it('keeps out a wall time longer than the step itself ran (the later fix lasted about 24s)', () => {
    const short = step({ runId: 'run-2', startedAt: '2026-12-03T19:44:00.000Z', endedAt: '2026-12-03T19:44:24.000Z', usage: { tokens: 50_000, wallMs: 252_000 } })
    expect(guardUsage(short, [])).toMatchObject({ tokens: null, gap: 'stale' })
  })

  it('flags a total equal to the sum of its seats as double-counted (NOM-44: round 2 spanned 2 x 1,509,061)', () => {
    const review = step({ step: 'pr-reviewer', usage: { tokens: 1_509_061, wallMs: 200_000, subagents: [{ totalTokens: 1_000_000 }, { totalTokens: 509_061 }] } })
    expect(guardUsage(review, [])).toMatchObject({ tokens: 1_509_061, doubleCounted: true })
    const honest = step({ step: 'pr-reviewer', usage: { tokens: 90_000, wallMs: 200_000, subagents: [{ totalTokens: 1_000_000 }, { totalTokens: 509_061 }] } })
    expect(guardUsage(honest, [])?.doubleCounted).toBeUndefined()
  })
})
