import { describe, expect, it } from 'vitest'
import { appOf, blastRadiusPaths, decideTier, parseSizeFlag, riskWordIn, sizeTier, tierSignals } from './size-tier.ts'

const nav = { facts: ['apps/web/components/nav.tsx:12: the nav lists Home and Explore'], touches: ['apps/web/components/nav.tsx', 'apps/web/components/nav.test.tsx'] }

describe('sizeTier (NOM-79): deterministic, no model call', () => {
  it('reads a one-app UI/nav change of three files or fewer as xs', () => {
    expect(sizeTier(nav, 'Add a "My Recipes" entry to the nav')).toBe('xs')
    expect(decideTier(nav, 'Add a nav entry').reasons[0]).toMatch(/2 files in 1 app, UI\/copy\/nav only/)
  })
  it('reads a small non-UI change as s, a wider one as m, and a very wide one as l', () => {
    expect(sizeTier({ touches: ['apps/web/lib/format.ts', 'apps/web/lib/format.test.ts'] }, 'format dates')).toBe('s')
    expect(sizeTier({ touches: Array.from({ length: 12 }, (_, i) => `apps/web/lib/f${i}.ts`) }, 'refactor')).toBe('m')
    expect(sizeTier({ touches: Array.from({ length: 30 }, (_, i) => `apps/a${i % 5}/f${i}.ts`) }, 'refactor')).toBe('l')
  })
  it('runs the full path (l) when explore listed no touches: an unknown size is never shrunk', () => {
    expect(sizeTier({ facts: ['apps/web/components/nav.tsx:1: x'] }, 'nav')).toBe('l')
    expect(sizeTier(null, 'nav')).toBe('l')
  })
  it('puts anything touching an API route, auth, a schema, a migration or env/config at m or above', () => {
    for (const path of ['apps/web/app/api/recipes/route.ts', 'apps/web/lib/auth.ts', 'prisma/schema.prisma', 'db/migrations/0003_add.sql', 'apps/web/.env.example', 'apps/web/next.config.ts']) {
      expect(sizeTier({ touches: [path] }, 'small')).toBe('m')
    }
    expect(sizeTier({ touches: [] }, 'Add an API endpoint for the nav')).toBe('l')
    expect(decideTier(null, 'Add an API endpoint for the nav', 's').tier).toBe('m')
    expect(tierSignals(nav, 'the recipes page for logged-in users').risks).toEqual([])
    // An author card is not auth.
    expect(sizeTier({ touches: ['apps/web/components/AuthorCard.tsx'] }, 'show the author')).toBe('xs')
  })
  it('lets --size override the signals but never below m on a risky change, and --full-review makes it l', () => {
    expect(sizeTier(nav, 'nav', 'l')).toBe('l')
    expect(sizeTier({ touches: Array.from({ length: 12 }, (_, i) => `apps/web/lib/f${i}.ts`) }, 'x', 'xs')).toBe('xs')
    const risky = decideTier({ touches: ['prisma/schema.prisma'] }, 'x', 'xs')
    expect(risky.tier).toBe('m')
    expect(risky.floor).toBe('m')
    expect(risky.reasons.join(' ')).toMatch(/cannot go below m/)
    expect(sizeTier(nav, 'nav', null, true)).toBe('l')
  })
  it('names the app of a path and reads a spec\'s blast radius without its Excluded list', () => {
    expect(appOf('apps/web/x/y.ts')).toBe('apps/web')
    expect(appOf('src/x.ts')).toBe('src')
    expect(appOf('README.md')).toBe('.')
    const spec = '# X\n## Blast radius\n\n- `apps/web/components/nav.tsx`\n- apps/web/app/layout.tsx\n- Excluded:\n  - apps/web/lib/auth.ts\n'
    expect(blastRadiusPaths(spec)).toEqual(['apps/web/components/nav.tsx', 'apps/web/app/layout.tsx'])
  })
  it('parses --size and refuses anything else', () => {
    expect(parseSizeFlag(undefined)).toBeUndefined()
    expect(parseSizeFlag('XS')).toBe('xs')
    expect(() => parseSizeFlag('huge')).toThrow(/--size takes xs, s, m or l/)
  })
})

describe('the risk floor (NOM-79 follow-up): touched paths decide, idea words only without a touch list', () => {
  const decision = 'The tab bar entry links to the existing saved recipes screen, while no flat saved-recipes list or endpoint exists, so this is the smallest change that ships the label.'
  const touches = ['apps/web/components/site-header.tsx', 'apps/web/components/site-header.test.tsx', 'apps/ios/Nomnom/Views/FloatingTabBar.swift', 'apps/ios/Nomnom/Views/RootView.swift']

  it('sizes the NOM-79 nav label as s: the decision\'s negated "endpoint" sets no floor when explore listed UI touches', () => {
    const tier = decideTier({ touches }, decision)
    expect(tier.tier).toBe('s')
    expect(tier.floor).toBeNull()
    expect(tier.signals.riskFrom).toBe('paths')
    expect(tier.reasons.join('; ')).toMatch(/no risk in the touched paths; the idea's "endpoint" is not read/)
    // Even an un-negated mention does not floor a change whose touches carry no risk.
    expect(sizeTier({ touches }, 'Add a new API endpoint for saved recipes')).toBe('s')
  })
  it('still floors a touched API route at m, and says the paths decided', () => {
    const tier = decideTier({ touches: [...touches, 'apps/web/app/api/saved-recipes/route.ts'] }, decision)
    expect(tier.tier).toBe('m')
    expect(tier.reasons.join('; ')).toMatch(/risk \(api\) from touched paths: at least m/)
    expect(decideTier({ touches: ['apps/web/app/api/saved-recipes/route.ts'] }, 'x', 'xs').tier).toBe('m')
  })
  it('floors at m on a risk explore flagged without touching a risky path yet, and --size cannot go below it', () => {
    const tier = decideTier({ touches, risks: ['api'] }, 'a nav label', 'xs')
    expect(tier.tier).toBe('m')
    expect(tier.reasons.join('; ')).toMatch(/from explore's flagged risks.*cannot go below m/)
  })
  it('reads the idea\'s words when there is no explore touch list: "add a new API endpoint" is m, a negated mention is not', () => {
    const idea = decideTier(null, 'Add a new API endpoint for saved recipes', 's')
    expect(idea.tier).toBe('m')
    expect(idea.signals.riskFrom).toBe('idea')
    expect(idea.reasons.join('; ')).toMatch(/from idea keywords \(no explore touch list\)/)
    expect(sizeTier({ touches: [] }, 'add a new API endpoint')).toBe('l')
    expect(decideTier(null, decision, 's').tier).toBe('s')
    // The draft's blast radius is a fallback too: the idea's words still count beside its paths.
    expect(sizeTier({ touches, touchesFrom: 'blast-radius' }, 'Add a new API endpoint')).toBe('m')
    expect(sizeTier({ touches, touchesFrom: 'blast-radius' }, decision)).toBe('s')
  })
  it('ignores a risk keyword an earlier word of its own clause negates', () => {
    for (const text of [decision, 'This needs no new endpoint.', 'Ship it without an endpoint', 'It does not touch the API routes', 'no schema change', 'It doesn\'t need a migration']) {
      expect([riskWordIn(text, 'api'), riskWordIn(text, 'schema'), riskWordIn(text, 'migration')]).toEqual([null, null, null])
    }
    expect(riskWordIn('Add a new API endpoint', 'api')).toBe('endpoint')
    // The negation ends with its clause.
    expect(riskWordIn('No new screen; add a webhook', 'api')).toBe('webhook')
    expect(riskWordIn('There is no list today, but we add an endpoint', 'api')).toBe('endpoint')
  })
})
