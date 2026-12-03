// SCOOP-66: the review seats scale with the size tier (XS 1–2, S 2, M 3–4, L 6, --full-review 6), the seats the diff
// needs are kept within the cap, the routine seats are routed to the lighter session model and the lead turns to the
// strong one, every seat shares one budgeted packet with the guidelines' rule lines, and the plan runs only the panel.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { SESSION_ROUTING, routeOf } from './models.ts'
import { RULES_BUDGET_CHARS, buildPacket, rulesDigest } from './packet.ts'
import { planStep } from './plan.ts'
import { SEATS, openingPrompt, sharedPrefix, verifyPrompt, type PrContext } from './review.ts'
import { BASE_SEATS, SEAT_CAP, neededSeats, selectSeats, seatsLine } from './seats.ts'
import { routedModel } from './local.ts'

const temps: string[] = []
afterAll(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true })
})

const UI_NAV = ['apps/web/components/nav.tsx']
const S_CHANGE = ['apps/web/lib/format.ts', 'apps/web/lib/format.test.ts', 'apps/web/lib/dates.ts']
const M_CHANGE = ['apps/web/app/api/routes/route.ts', 'apps/web/lib/vroom.ts', 'apps/web/lib/vroom.test.ts', 'apps/web/components/RouteMap.tsx', 'apps/web/lib/db/queries.ts']
const L_CHANGE = Array.from({ length: 24 }, (_, i) => `packages/p${i % 4}/src/f${i}.ts`)

describe('selectSeats: the tier caps the panel', () => {
  it('has the documented caps and base seats', () => {
    expect({ cap: SEAT_CAP, base: BASE_SEATS }).toEqual({ cap: { xs: 2, s: 2, m: 4, l: 6 }, base: { xs: ['nova'], s: ['nova', 'reba'], m: ['nova', 'reba', 'ava'], l: SEATS } })
  })

  it.each([
    ['xs', UI_NAV, 2],
    ['s', S_CHANGE, 2],
    ['m', M_CHANGE, 4],
    ['l', L_CHANGE, 6],
  ] as const)('computes %s from the diff and runs %#: within its cap', (tier, changed, max) => {
    const selection = selectSeats({ changed })
    expect({ tier: selection.tier, from: selection.tierFrom, within: selection.seats.length <= max && selection.seats.length >= 1, cap: selection.cap }).toEqual({ tier, from: 'diff', within: true, cap: max })
  })

  it('XS UI change: the design-system seat is kept beside Nova', () => {
    expect(selectSeats({ changed: UI_NAV }).seats).toEqual(['nova', 'iris'])
  })

  it('M change touching an API route and UI: security and design-system seats are kept, four seats, not six', () => {
    const selection = selectSeats({ changed: M_CHANGE })
    expect({ seats: selection.seats, count: selection.seats.length, capped: selection.capped, reasons: selection.reasons.some((reason) => reason.startsWith('ava needed (security path')) }).toEqual({ seats: ['ava', 'nova', 'reba', 'iris'], count: 4, capped: ['cole'], reasons: true })
  })

  it('names the needed seats the cap left out', () => {
    const selection = selectSeats({ changed: ['apps/web/components/Button.tsx', 'apps/web/lib/cache.ts', 'scripts/build.sh'], recorded: 's' })
    expect({ seats: selection.seats, capped: selection.capped }).toEqual({ seats: ['nova', 'iris'], capped: ['reba', 'cole', 'dex'] })
  })

  it('--full-review runs all six whatever the tier', () => {
    const selection = selectSeats({ changed: UI_NAV, fullReview: true })
    expect({ seats: selection.seats, tier: selection.tier, reason: selection.reasons.at(-1) }).toEqual({ seats: [...SEATS], tier: 'xs', reason: '--full-review: all six seats' })
  })

  it('takes the recorded tier over the diff, and --size over both, never below m on a risky diff', () => {
    expect({
      recorded: [selectSeats({ changed: L_CHANGE, recorded: 's' }).tier, selectSeats({ changed: L_CHANGE, recorded: 's' }).tierFrom],
      flag: [selectSeats({ changed: S_CHANGE, recorded: 'l', size: 'xs' }).tier, selectSeats({ changed: S_CHANGE, recorded: 'l', size: 'xs' }).tierFrom],
      floored: selectSeats({ changed: ['apps/web/app/api/x/route.ts'], size: 'xs' }).tier,
    }).toEqual({ recorded: ['s', 'recorded'], flag: ['xs', 'flag'], floored: 'm' })
  })

  it('is deterministic and keeps the canonical seat order', () => {
    const a = selectSeats({ changed: M_CHANGE })
    const b = selectSeats({ changed: [...M_CHANGE].reverse() })
    expect({ same: a.seats, ordered: a.seats.every((seat, i) => i === 0 || SEATS.indexOf(seat) > SEATS.indexOf(a.seats[i - 1]!)), line: seatsLine(a).startsWith('Seats: ava, nova, reba, iris (') }).toEqual({ same: b.seats, ordered: true, line: true })
  })
})

describe('neededSeats: what the changed paths call for', () => {
  it.each([
    ['ava', 'apps/web/lib/auth/session.ts'],
    ['ava', '.env.example'],
    ['ava', 'prisma/migrations/2026_add/migration.sql'],
    ['iris', 'apps/web/components/Card.tsx'],
    ['cole', 'apps/web/lib/db/queries.ts'],
    ['dex', 'package.json'],
    ['reba', 'apps/web/lib/x.ts'],
  ] as const)('calls %s for %s', (seat, path) => {
    expect(neededSeats([path]).map((entry) => entry.seat)).toContain(seat)
  })

  it('calls no testing seat for docs alone', () => {
    expect(neededSeats(['docs/guide.md']).map((entry) => entry.seat)).toEqual(['dex'])
  })
})

describe('model routing: routine seats on the lighter model, the lead turns on the strong one', () => {
  it('routes the seats stage to sonnet and every other stage to opus by default', () => {
    const repo = tmpdir()
    expect({ routing: SESSION_ROUTING, seats: routedModel('ava', 'seats', '/'), verifier: routedModel('quinn', 'verifier', '/'), docs: routedModel('nova', 'documents', '/'), checks: routedModel('quinn', 'checks', '/'), route: routeOf('seats'), repo: typeof repo }).toEqual({
      routing: { seats: 'sonnet', lead: 'opus' },
      seats: { model: 'sonnet' },
      verifier: { model: 'opus' },
      docs: { model: 'opus' },
      checks: { model: 'opus' },
      route: 'seats',
      repo: 'string',
    })
  })

  it('takes aspira.json pr-reviewer.seats / .lead, and pr-reviewer.<agent> over both', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pr-review-models-'))
    temps.push(dir)
    await writeFile(join(dir, 'aspira.json'), JSON.stringify({ models: { 'pr-reviewer.seats': { model: 'haiku', effort: 'low' }, 'pr-reviewer.lead': 'sonnet', 'pr-reviewer.ava': 'opus' } }))
    expect({ reba: routedModel('reba', 'seats', dir), ava: routedModel('ava', 'seats', dir), quinn: routedModel('quinn', 'verifier', dir) }).toEqual({ reba: { model: 'haiku', effort: 'low' }, ava: { model: 'opus', effort: 'low' }, quinn: { model: 'sonnet' } })
  })
})

describe('rulesDigest: one budgeted copy of the rule lines for every seat', () => {
  const pages = new Map([
    ['REQUIRED.md', 'REV-001 Read the rules.'],
    ['INDEX.md', '- PATTERN-001 index line'],
    ['testing.md', '# Testing\n\n- TEST-007 Stand in only for the boundaries.\nNo rule on this line.\n- TEST-007 Stand in only for the boundaries.\n'],
    ['api.md', '# API\n\n1. PATTERN-012 Validate at the boundary.\n'],
  ])

  it('keeps each rule line once, by page in name order, and skips the required reading and the index', () => {
    expect(rulesDigest(pages, ['REQUIRED.md', 'INDEX.md'])).toEqual({ text: '### api.md\n- PATTERN-012 Validate at the boundary.\n\n### testing.md\n- TEST-007 Stand in only for the boundaries.\n\nEvery rule line of those pages is here.', rules: 2, cut: 0 })
  })

  it('cuts at the budget and says how many lines it cut', () => {
    const many = new Map([['big.md', Array.from({ length: 2000 }, (_, i) => `- REV-${String(i).padStart(3, '0')} rule number ${i} with some words to make it long enough`).join('\n')]])
    const digest = rulesDigest(many, [])!
    expect({ within: digest.text.length <= RULES_BUDGET_CHARS + 200, cut: digest.cut > 0, says: digest.text.includes('more rule lines cut at the 12,000-character budget') }).toEqual({ within: true, cut: true, says: true })
  })

  it('is null when the pages state no rule, and the packet carries it under its own heading', () => {
    const digest = rulesDigest(pages, ['REQUIRED.md', 'INDEX.md'])!
    const packet = buildPacket({ label: 'o/n#1', description: '', patch: '', changed: [], required: null, rules: digest.text })
    expect({ none: rulesDigest(new Map([['a.md', 'no rules']]), []), heading: packet.text.includes('## Rules from the guidelines'), rule: packet.text.includes('PATTERN-012') }).toEqual({ none: null, heading: true, rule: true })
  })

  it('tells a seat not to re-read the pages when the packet carries the rules', () => {
    const pr: PrContext = { label: 'o/n#1', repoPath: '/r', knowledgePath: '/k', knowledgeRequiredFile: '/k/REQUIRED.md', packet: 'P', packetRules: true }
    expect({ with: sharedPrefix(pr).includes('do not read the pages again'), without: sharedPrefix({ ...pr, packetRules: false }).includes('Read the pages that cover what this diff touches') }).toEqual({ with: true, without: true })
  })
})

describe('the plan and the prompts run only the panel', () => {
  const pr = (seats?: PrContext['seats']): PrContext => ({ label: 'o/n#1', repoPath: '/r', ...(seats === undefined ? {} : { seats }) })

  it('asks for one turn per selected seat, all six by default', () => {
    const small = planStep({ pr: pr(['nova', 'iris']), maxRounds: 4, finish: false, outputs: () => undefined })
    const all = planStep({ pr: pr(), maxRounds: 4, finish: false, outputs: () => undefined })
    expect({ small: small.done ? null : small.tasks.map((task) => task.agent), all: all.done ? null : all.tasks.length }).toEqual({ small: ['nova', 'iris'], all: 6 })
  })

  it('names the other seats of a small panel, keeps the six-seat wording byte for byte, and counts Quinn\'s reviewers', () => {
    expect({
      two: openingPrompt('nova', pr(['nova', 'iris'])).includes('One other seat is reviewing the same diff in parallel through their own lenses (Iris, design system)'),
      one: openingPrompt('nova', pr(['nova'])).includes('No other seat is reviewing this diff'),
      six: openingPrompt('nova', pr([...SEATS])) === openingPrompt('nova', pr()),
      quinn: verifyPrompt(1, pr(['nova', 'iris'])).includes('independent of the 2 reviewers'),
    }).toEqual({ two: true, one: true, six: true, quinn: true })
  })

  it('settles a two-seat round on those two seats alone', () => {
    const outputs = new Map<string, unknown>([
      ['round-1-nova', { agreed: true, raised: [], disputed: [], openPoints: [], note: 'ok' }],
      ['round-1-iris', { agreed: true, raised: [], disputed: [], openPoints: [], note: 'ok' }],
      ['round-1-quinn', { agreed: true, openPoints: [], rejected: [], duplicates: [], note: 'ok' }],
    ])
    const next = planStep({ pr: pr(['nova', 'iris']), maxRounds: 4, finish: false, outputs: (id) => outputs.get(id) })
    expect(next.done ? null : next.stage).toBe('documents')
  })
})
