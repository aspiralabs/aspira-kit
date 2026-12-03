// Which review seats a PR gets (SCOOP-66), pure: no eve, no Node.js builtin, because plan.ts and the
// pr-debator workflow body import it. SCOOP-66's M-size review ran all six seats on the heavy model for
// 136 turns and $30.34, more than the whole build. The seats now scale with the size tier:
//
//   tier   cap  base seats (filled after the needed ones)
//   xs     2    nova
//   s      2    nova, reba
//   m      4    nova, reba, ava
//   l      6    all six
//   --full-review: all six, whatever the tier.
//
// The tier is --size when given, else the one the spec writer or planner recorded for the ticket
// (trace/review.json `sizeTier`), else computed from the changed paths by the same deterministic rules (common/lib/size-tier.ts; a
// risky path is at least m). Within the cap, the seats the diff needs come first, in this priority:
//
//   ava   security        an API route, auth/session/permission, schema, migration, env/config or secret path,
//                         a webhook, infra (the size tier's risk paths plus secrets/crypto/tokens/infra)
//   iris  design system   a UI file: .tsx/.jsx/.vue/.svelte/.css/.scss, components/, app/ pages, the mobile app
//   reba  testing         source changed with no test beside it, or tests changed
//   cole  performance     a query, migration, schema, cache, queue, worker or batch path
//   dex   developer exp.  config, scripts, CLI, docs, package manifests, CI
//
// Nova (architecture) always sits first: it leads the panel and writes the fix list. Then the needed seats, then
// the tier's base seats, in order, until the cap. The seats keep their canonical order in the review.

import { decideTier, type SizeTier } from '@aspiralabs/ai/common/lib/size-tier'
import { SEATS, type Seat } from './review.ts'

export const SEAT_CAP: Readonly<Record<SizeTier, number>> = { xs: 2, s: 2, m: 4, l: 6 }
export const BASE_SEATS: Readonly<Record<SizeTier, readonly Seat[]>> = { xs: ['nova'], s: ['nova', 'reba'], m: ['nova', 'reba', 'ava'], l: SEATS }
/** The order the needed seats claim the cap in. */
export const NEED_PRIORITY: readonly Seat[] = ['ava', 'iris', 'reba', 'cole', 'dex']

const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|tests?|e2e)\/|_test\.(?:go|py)$|(?:^|\/)test_[^/]+\.py$/i
const DOCS = /\.(?:md|mdx|txt|rst)$|^docs\//i
const UI = /\.(?:tsx|jsx|vue|svelte|astro|css|scss|sass|less)$|(?:^|\/)components?\/|^apps\/mobile\//i
const SECURITY =
  /(?:^|\/)(?:api|trpc|routers?|server\/actions?|middleware|auth|sessions?|permissions?|rbac|acl|webhooks?|crypto|secrets?|tokens?|oauth|sso)(?:[./_-]|$)|(?:^|\/)route\.[cm]?[jt]s$|(?:^|\/)\.env|(?:^|\/)env\.[cm]?[jt]s$|(?:^|\/)(?:prisma|drizzle|migrations?)\/|\.prisma$|\.sql$|(?:^|\/)Dockerfile$|^infra\/|\.tf$|^\.github\/workflows\//i
const PERFORMANCE = /(?:^|\/)(?:db|database|queries|query|repositor(?:y|ies)|cache|caching|queues?|workers?|jobs?|batch|cron)(?:[./_-]|$)|(?:^|\/)migrations?\/|\.sql$|\.prisma$|(?:^|\/)schema\.[cm]?[jt]s$/i
const DX = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|pnpm-workspace\.yaml|turbo\.json|vercel\.json|Makefile|justfile)$|(?:^|\/)(?:scripts?|bin|cli)\/|eslint|prettier|\.config\.[cm]?[jt]s$|^\.github\/|\.ya?ml$|\.sh$|\.md$|^docs\//i

/** Each seat the changed paths call for, with the first path that called for it. */
export function neededSeats(changed: readonly string[]): { seat: Seat; because: string }[] {
  const out: { seat: Seat; because: string }[] = []
  const first = (pattern: RegExp, paths: readonly string[] = changed) => paths.find((path) => pattern.test(path))
  const code = changed.filter((path) => !TEST.test(path) && !DOCS.test(path))
  const tests = changed.filter((path) => TEST.test(path))
  const add = (seat: Seat, because: string | undefined, why: string) => {
    if (because !== undefined) out.push({ seat, because: `${why}: ${because}` })
  }
  add('ava', first(SECURITY), 'security path')
  add('iris', first(UI, code), 'UI file')
  if (tests.length > 0) add('reba', tests[0], 'tests changed')
  else add('reba', code.find((path) => /\.(?:[cm]?[jt]sx?|py|go|rb|rs)$/.test(path) && !UI.test(path)), 'source changed with no test beside it')
  add('cole', first(PERFORMANCE), 'data or performance path')
  add('dex', first(DX), 'tooling, config or docs')
  return NEED_PRIORITY.flatMap((seat) => out.filter((entry) => entry.seat === seat))
}

export type TierSource = 'recorded' | 'flag' | 'diff'

export type SeatSelectionInput = {
  /** The changed paths of the diff under review. */
  changed: readonly string[]
  /** The tier the ticket's spec writer or planner recorded, if any. */
  recorded?: SizeTier | null
  /** --size. A recorded tier wins over it only when the flag is absent. */
  size?: SizeTier | null
  /** --full-review: all six seats. */
  fullReview?: boolean
}

export type SeatSelection = {
  tier: SizeTier
  tierFrom: TierSource
  fullReview: boolean
  cap: number
  seats: Seat[]
  /** Seats the diff called for, with why, in priority order (some may be over the cap). */
  needed: { seat: Seat; because: string }[]
  /** Needed seats the cap left out. */
  capped: Seat[]
  reasons: string[]
}

/** The seats this review runs, with the tier and why. Deterministic: the same input is the same panel. */
export function selectSeats(input: SeatSelectionInput): SeatSelection {
  const fullReview = input.fullReview === true
  let tier: SizeTier
  let tierFrom: TierSource
  const reasons: string[] = []
  if (input.size) {
    // --size never goes below m on a risky diff, as for the spec writer and planner.
    const decided = decideTier({ touches: input.changed }, '', input.size)
    tier = decided.tier
    tierFrom = 'flag'
    reasons.push(`size tier ${tier.toUpperCase()} from --size ${input.size}${decided.tier !== input.size ? ' (raised: risky paths are at least m)' : ''}`)
  } else if (input.recorded) {
    tier = input.recorded
    tierFrom = 'recorded'
    reasons.push(`size tier ${tier.toUpperCase()} as the ticket's spec/plan recorded it`)
  } else {
    const decided = decideTier({ touches: input.changed }, '')
    tier = decided.tier
    tierFrom = 'diff'
    reasons.push(`size tier ${tier.toUpperCase()} computed from the diff (${decided.reasons.join('; ')})`)
  }
  const needed = neededSeats(input.changed)
  if (fullReview) {
    reasons.push('--full-review: all six seats')
    return { tier, tierFrom, fullReview, cap: SEATS.length, seats: [...SEATS], needed, capped: [], reasons }
  }
  const cap = SEAT_CAP[tier]
  const chosen: Seat[] = []
  // Nova, the architecture seat, always sits: it is the panel's lead, and it writes the fix list and checks the summary.
  for (const seat of ['nova' as const, ...needed.map((entry) => entry.seat), ...BASE_SEATS[tier]]) if (!chosen.includes(seat) && chosen.length < cap) chosen.push(seat)
  const capped = needed.map((entry) => entry.seat).filter((seat) => !chosen.includes(seat))
  reasons.push(`cap ${cap} seat${cap === 1 ? '' : 's'} at ${tier.toUpperCase()}`)
  for (const entry of needed) if (chosen.includes(entry.seat)) reasons.push(`${entry.seat} needed (${entry.because})`)
  if (capped.length > 0) reasons.push(`over the cap, left out: ${capped.join(', ')}`)
  return { tier, tierFrom, fullReview, cap, seats: SEATS.filter((seat) => chosen.includes(seat)), needed, capped, reasons }
}

/** One line for the run notes and the stage output. */
export const seatsLine = (selection: Pick<SeatSelection, 'seats' | 'reasons'>): string => `Seats: ${selection.seats.join(', ')} (${selection.reasons.join('; ')})`
