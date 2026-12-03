// The size tier in a build-feature run (NOM-79): `--size` and `--full-review` ride on the run record
// and are passed to the spec writer and the planner; the tier their exports computed is read back
// from trace/review.json into the run state, for the Build Summary and the telemetry. Computed only:
// no Notion property holds it.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { SIZE_TIERS, type SizeTier } from '@aspiralabs/ai/common/lib/size-tier'
import type { RunState } from '#build-feature/run-state.ts'

const EXPORTS = { 'spec-writer': 'spec.reviewed', planner: 'plan.review' } as const

const recordSchema = z.looseObject({ sizeTier: z.looseObject({ tier: z.enum(SIZE_TIERS), reasons: z.array(z.string()).default([]) }).optional() })

/** The tier a spec-writer or planner export recorded in its trace/review.json, or null when it recorded none. */
export async function readSizeTier(folder: string, step: keyof typeof EXPORTS): Promise<RunState['sizeTier']> {
  const text = await readFile(join(folder, EXPORTS[step], 'trace', 'review.json'), 'utf8').catch(() => null)
  if (text === null) return null
  try {
    const parsed = recordSchema.safeParse(JSON.parse(text))
    return parsed.success && parsed.data.sizeTier ? { tier: parsed.data.sizeTier.tier, reasons: parsed.data.sizeTier.reasons, step } : null
  } catch {
    return null
  }
}

/** The route facts a run's --size and --full-review give. */
export const sizeFacts = (ctx: { size?: SizeTier; fullReview?: boolean }): { size?: SizeTier; fullReview?: boolean } => ({ ...(ctx.size === undefined ? {} : { size: ctx.size }), ...(ctx.fullReview ? { fullReview: true } : {}) })

/** The Build Summary's tier line, or nothing before a spec writer or planner recorded one. */
export const sizeTierLines = (state: Pick<RunState, 'sizeTier'>): string[] => (state.sizeTier ? [`Size tier: ${state.sizeTier.tier.toUpperCase()} (from the ${state.sizeTier.step}${state.sizeTier.reasons.length ? `: ${state.sizeTier.reasons.join('; ')}` : ''})`] : [])
