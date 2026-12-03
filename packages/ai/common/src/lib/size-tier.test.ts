import { describe, expect, it } from 'vitest'
import { appOf, blastRadiusPaths, decideTier, parseSizeFlag, sizeTier, tierSignals } from './size-tier.ts'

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
    expect(sizeTier(nav, 'Add an API endpoint for the nav')).toBe('m')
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
