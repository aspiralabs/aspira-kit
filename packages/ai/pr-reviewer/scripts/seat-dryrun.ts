// SCOOP-66 dry run: what a review runs per size tier, with no model call. For XS, S, M, L and --full-review it prints
// the seat count, the seats, the model each turn kind runs on in the default mode, and an approximate prompt-token
// estimate of one review (two rounds): the shared budgeted packet against the old six seats that each reloaded the
// diff and the guideline pages. Tokens are chars / 4 of the real prompt parts where the kit has them (the personas,
// the shared instructions, the packet built from a synthetic diff) and stated assumptions where it does not (the size
// of the Notion guideline pages). Run: node --import amaro/strip --experimental-strip-types scripts/seat-dryrun.ts

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SESSION_ROUTING, routeOf } from '../agent/lib/models.ts'
import { RULES_BUDGET_CHARS, buildPacket, packetTokens } from '../agent/lib/packet.ts'
import { SEATS, openingPrompt, sharedPrefix, type PrContext, type Reviewer } from '../agent/lib/review.ts'
import { selectSeats } from '../agent/lib/seats.ts'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const persona = (who: Reviewer) => readFileSync(join(here, 'agent', 'subagents', who, 'persona.md'), 'utf8')
const tokens = (text: string) => packetTokens(text.length)

/** Assumptions, in tokens: the Notion guidelines are not in this repository. */
const REQUIRED_TOKENS = 8_000
const OTHER_PAGES_TOKENS = 40_000
/** The share of the other pages a seat read when each seat loaded them itself. */
const PAGES_READ_SHARE = 0.5
/** The share of the diff's hunks a seat fetches through its lens (the packet is an index, not the diff). */
const LENS_SHARE = 0.4
/** Cache reads bill at about a tenth of fresh input. */
const CACHE_READ = 0.1
const ROUNDS = 2

type Scenario = { name: string; changed: string[]; patchTokens: number; fullReview?: boolean; size?: 'xs' | 's' | 'm' | 'l' }
const scenarios: Scenario[] = [
  { name: 'XS', changed: ['apps/web/components/nav.tsx'], patchTokens: 1_500 },
  { name: 'S', changed: ['apps/web/lib/format.ts', 'apps/web/lib/format.test.ts', 'apps/web/lib/dates.ts'], patchTokens: 6_000 },
  {
    name: 'M (SCOOP-66-like)',
    changed: ['apps/web/app/api/routes/route.ts', 'apps/web/lib/vroom.ts', 'apps/web/lib/vroom.test.ts', 'apps/web/components/RouteMap.tsx', 'apps/web/lib/db/queries.ts', 'apps/web/lib/route-plan.ts', 'apps/web/lib/route-plan.test.ts', 'apps/web/test/integration/vroom.int.test.ts', 'apps/web/components/RouteList.tsx', 'apps/web/lib/geo.ts'],
    patchTokens: 40_000,
  },
  { name: 'L', changed: Array.from({ length: 30 }, (_, i) => `packages/p${i % 4}/src/f${i}.ts`), patchTokens: 120_000 },
  { name: 'M --full-review', changed: ['apps/web/app/api/routes/route.ts', 'apps/web/lib/vroom.ts', 'apps/web/components/RouteMap.tsx'], patchTokens: 40_000, fullReview: true },
]

const pad = (text: string | number, width: number) => String(text).padEnd(width)
const k = (n: number) => `${(n / 1000).toFixed(1)}k`
const lines: string[] = []
const out = (line = '') => lines.push(line)

out('SCOOP-66 pr-reviewer dry run: seats, models and prompt tokens per size tier (no model call)')
out(`Assumptions: required reading ${k(REQUIRED_TOKENS)} tok, other guideline pages ${k(OTHER_PAGES_TOKENS)} tok (old: each seat read ${PAGES_READ_SHARE * 100}% of them), lens hunks ${LENS_SHARE * 100}% of the diff per seat, ${ROUNDS} rounds, cache reads at ${CACHE_READ}x; rules digest capped at ${RULES_BUDGET_CHARS} chars.`)
out(`Routing (default mode): seats -> ${SESSION_ROUTING.seats}; Quinn, documents, checks -> ${SESSION_ROUTING.lead}. Old: every seat and Quinn on opus.`)
out()
out([pad('tier', 18), pad('seats', 6), pad('panel', 30), pad('old 6-seat tok', 15), pad('new tok', 10), pad('new eff. tok', 13), pad('saved', 7)].join(''))

for (const scenario of scenarios) {
  const selection = selectSeats({ changed: scenario.changed, ...(scenario.size === undefined ? {} : { size: scenario.size }), fullReview: scenario.fullReview === true })
  const required = 'R'.repeat(REQUIRED_TOKENS * 4)
  const digest = 'D'.repeat(RULES_BUDGET_CHARS)
  const packet = buildPacket({ label: 'o/n#56', description: 'Route planner', patch: '', changed: scenario.changed, required, rules: digest }).text
  const pr: PrContext = { label: 'o/n#56', repoPath: '/repo', knowledgePath: '/k', knowledgeRequiredFile: '/k/REQUIRED.md', packet, seats: selection.seats, packetRules: true }
  const prefix = tokens(sharedPrefix(pr))
  const turn = (who: (typeof SEATS)[number]) => tokens(persona(who)) + tokens(openingPrompt(who, pr))
  // Old: six seats, each reloading the whole diff, the required reading and half the guideline pages, every round.
  const oldSeat = (who: (typeof SEATS)[number]) => tokens(sharedPrefix({ ...pr, packet: null, seats: undefined, packetRules: false })) + REQUIRED_TOKENS + scenario.patchTokens + OTHER_PAGES_TOKENS * PAGES_READ_SHARE + turn(who)
  const oldTotal = ROUNDS * SEATS.reduce((sum, who) => sum + oldSeat(who), 0)
  // New: the packet once per round as a shared prefix (first read fresh, the rest cache reads), each seat's own turn and lens hunks.
  const own = (who: (typeof SEATS)[number]) => turn(who) + scenario.patchTokens * LENS_SHARE
  const newTotal = ROUNDS * selection.seats.reduce((sum, who) => sum + prefix + own(who), 0)
  const newEffective = ROUNDS * (prefix + selection.seats.reduce((sum, who, i) => sum + (i === 0 ? 0 : prefix * CACHE_READ) + own(who), 0))
  const saved = 1 - newEffective / oldTotal
  out([pad(scenario.name, 18), pad(selection.seats.length, 6), pad(selection.seats.join(','), 30), pad(k(oldTotal), 15), pad(k(newTotal), 10), pad(k(newEffective), 13), pad(`${Math.round(saved * 100)}%`, 7)].join(''))
  out(`    tier ${selection.tier.toUpperCase()} from ${selection.tierFrom}; models: ${selection.seats.map((who) => `${who}=${SESSION_ROUTING[routeOf('seats')]}`).join(', ')}, quinn=${SESSION_ROUTING[routeOf('verifier')]}, documents/checks=${SESSION_ROUTING[routeOf('documents')]}`)
  out(`    shared packet ${k(prefix)} tok (built once); why: ${selection.reasons.join('; ')}`)
}
out()
out('old = the pre-SCOOP-66 shape: 6 seats per round, each seat reloading the diff and guidelines on the heavy model.')
out('new = tiered seats over the one shared packet (index + required reading + rules digest), each seat fetching only its lens hunks.')
out('new eff. = new with the shared packet billed as a cache read after the first seat of each round.')

console.log(lines.join('\n'))
