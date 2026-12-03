// The planner's size tier (NOM-79). The spec writer reads the tier from its exploration and records
// it, with the exploration, in spec.reviewed/trace/review.json; the planner reuses both instead of
// exploring the repository again. On XS it skips research, runs one planning-lite phase and builds
// the plan by code; S gets one correction pass; M and L run as before.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { excerptGuidelines, renderCompactPacket } from '@aspiralabs/ai/common/lib/packet'
import { appOf, blastRadiusPaths, citedFiles, decideTier, maxTier, REPAIR_ROUNDS_BY_TIER, SIZE_TIERS, type SizeTier, type TierDecision } from '@aspiralabs/ai/common/lib/size-tier'
import type { Research } from './plan.ts'

/** What the spec writer handed over: its tier decision and its exploration, either absent when the trace has none. */
export type SpecWriterHandoff = { decision: Pick<TierDecision, 'tier' | 'floor' | 'reasons'> & { signals?: { files: string[]; apps: string[] } } | null; exploration: { facts: string[]; constraints: string[]; uiEvidence: string[]; touches: string[] } | null }

const handoffSchema = z.looseObject({
  sizeTier: z.looseObject({ tier: z.enum(SIZE_TIERS), floor: z.enum(SIZE_TIERS).nullable().optional(), reasons: z.array(z.string()).default([]), signals: z.looseObject({ files: z.array(z.string()).default([]), apps: z.array(z.string()).default([]) }).optional() }).optional(),
  exploration: z.looseObject({ facts: z.array(z.string()).default([]), constraints: z.array(z.string()).default([]), uiEvidence: z.array(z.string()).default([]), touches: z.array(z.string()).optional() }).nullable().optional(),
})

/** The spec writer's trace/review.json beside the ticket's spec.reviewed/: its tier and exploration, or nothing when it is absent or unreadable. */
export async function specWriterHandoff(ticketFolder: string): Promise<SpecWriterHandoff> {
  const text = await readFile(join(ticketFolder, 'spec.reviewed', 'trace', 'review.json'), 'utf8').catch(() => null)
  if (text === null) return { decision: null, exploration: null }
  let json: unknown
  try { json = JSON.parse(text) } catch { return { decision: null, exploration: null } }
  const parsed = handoffSchema.safeParse(json)
  if (!parsed.success) return { decision: null, exploration: null }
  const { sizeTier, exploration } = parsed.data
  return {
    decision: sizeTier ? { tier: sizeTier.tier, floor: sizeTier.floor ?? null, reasons: sizeTier.reasons, ...(sizeTier.signals ? { signals: { files: sizeTier.signals.files, apps: sizeTier.signals.apps } } : {}) } : null,
    exploration: exploration ? { facts: exploration.facts, constraints: exploration.constraints, uiEvidence: exploration.uiEvidence, touches: exploration.touches ?? [] } : null,
  }
}

/**
 * The planner's tier: --full-review makes it l; --size wins, but never below the floor a risk set (m);
 * else the spec writer's recorded tier; else the tier the spec's blast radius gives.
 */
export function planTier(spec: string, handoff: SpecWriterHandoff, size?: SizeTier, fullReview = false): Pick<TierDecision, 'tier' | 'reasons'> & { source: 'spec-writer' | 'spec' } {
  const fromSpec = decideTier({ touches: blastRadiusPaths(spec), touchesFrom: 'blast-radius' }, '', null)
  const recorded = handoff.decision
  const floor = recorded ? recorded.floor : fromSpec.floor
  const base = recorded?.tier ?? fromSpec.tier
  const source = recorded ? ('spec-writer' as const) : ('spec' as const)
  const reasons = [...(recorded?.reasons ?? fromSpec.reasons)]
  let tier = size ?? base
  if (size) reasons.push(`--size ${size}`)
  if (floor && maxTier(tier, floor) !== tier) { reasons.push(`--size ${size} cannot go below ${floor} on a risky change`); tier = floor }
  if (fullReview) { tier = 'l'; reasons.push('--full-review: the full path') }
  return { tier, reasons, source }
}

/** Correction passes for a tier: xs none, s one, m and l two (as before tiers). */
export const repairRoundsFor = (tier: SizeTier): number => REPAIR_ROUNDS_BY_TIER[tier]

/** The rule ids whose text bears on a plan's tests and verification: what planning-lite gets instead of every rule. */
export function planningRuleIds(guidelines: string, ids: readonly string[]): string[] {
  return ids.filter((id) => /\b(?:tests?|testing|verif\w*|lint\w*|type ?check\w*|changesets?|commits?)\b/i.test(excerptGuidelines(guidelines, [id])))
}

/** The research record planning-lite works from on XS: the spec writer's exploration, settled, no rule checks (they are n/a by tier). */
export function researchFromExploration(exploration: NonNullable<SpecWriterHandoff['exploration']>): Research {
  return { facts: exploration.facts, checks: [], gaps: [], decisions: [], notes: exploration.constraints.length ? exploration.constraints.map((constraint) => `Constraint from the spec writer's exploration: ${constraint}`) : undefined }
}

/** The compact packet planning-lite reads: the spec's decisions, the exploration's facts, the touched areas' paths and only the planning rules. */
export function liteCompactPacket(args: { spec: string; guidelines: string; ruleIds: readonly string[]; files: readonly string[]; facts: readonly string[]; touches: readonly string[]; guidelinesSource: string }): string {
  const decisions = (args.spec.match(/^## Decisions[ \t]*$([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m)?.[1] ?? '').split('\n').filter((line) => line.startsWith('- '))
  const areas = [...new Set([...args.touches, ...blastRadiusPaths(args.spec), ...citedFiles(args.facts)].map(appOf))]
  return renderCompactPacket({ decisions, facts: args.facts, files: args.files, areas, guidelines: args.guidelines, rules: planningRuleIds(args.guidelines, args.ruleIds), guidelinesSource: args.guidelinesSource })
}

/** The checks an XS plan records for the rules it does not check (NOM-79): `n/a by tier`, so the trace says why rather than leaving them uncovered. */
export function tierRuleChecks(uncovered: readonly string[], tier: SizeTier): { rule: string; evidence: string }[] {
  return uncovered.map((rule) => ({ rule, evidence: `n/a by tier: a ${tier.toUpperCase()} plan skips the guideline coverage check; the implementor applies the rule and --full-review checks it.` }))
}

/**
 * Whether the planner reuses the spec writer's exploration instead of running its own explorers
 * (NOM-79 speed): on XS and S, when the spec writer's trace holds one. XS also skips research; S keeps
 * research, which starts from the exploration. M and L explore as before.
 */
export const reusesExploration = (tier: SizeTier, handoff: SpecWriterHandoff): boolean => (tier === 'xs' || tier === 's') && handoff.exploration !== null

/** The spec writer's exploration as research's settled starting evidence (S): in place of the planner's own explorers. */
export function specWriterSection(handoff: SpecWriterHandoff): string {
  const exploration = handoff.exploration
  if (!exploration) return ''
  return `\n\nSPEC WRITER EXPLORATION (settled evidence the spec writer gathered for this spec, in place of the planner's explorers; build on it, carry its touches into yours with their symbols and line windows, and read only what it leaves open):\n${JSON.stringify({ facts: exploration.facts, constraints: exploration.constraints, uiEvidence: exploration.uiEvidence, touches: exploration.touches })}`
}
