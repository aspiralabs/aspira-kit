import { describe, expect, it } from 'vitest'
import { excerptGuidelines, PACKET_MAX_PATHS, renderCompactPacket } from './packet.ts'

const guidelines = ['# Review rules', '', 'REV-001 Check the spec against the code.', 'More on REV-001.', '', '## REV-014 Authorization', 'Every route checks the session.', '', '- REV-022 Acceptance is observable.', '  - detail', '', '# Code', 'TS-004 Validate with zod.'].join('\n')

describe('excerptGuidelines (NOM-79)', () => {
  it('returns only the named rules, each with the lines under it, in guideline order', () => {
    const text = excerptGuidelines(guidelines, ['REV-022', 'REV-001'])
    expect(text).toBe('REV-001 Check the spec against the code.\nMore on REV-001.\n\n- REV-022 Acceptance is observable.\n  - detail')
    expect(excerptGuidelines(guidelines, ['REV-014'])).toBe('## REV-014 Authorization\nEvery route checks the session.')
    expect(excerptGuidelines(guidelines, ['REV-099'])).toBe('')
    expect(excerptGuidelines(guidelines, [])).toBe('')
  })
})

describe('renderCompactPacket (NOM-79)', () => {
  const files = ['apps/web/components/nav.tsx', 'apps/web/app/page.tsx', 'apps/api/src/index.ts', ...Array.from({ length: PACKET_MAX_PATHS }, (_, i) => `docs/p${i}.md`)]
  const packet = renderCompactPacket({ decisions: ['- **Q1 — Where?** Answer: the header.'], facts: ['the nav lists Home (apps/web/components/nav.tsx:12)'], files, areas: ['apps/web'], guidelines, rules: ['REV-014'], guidelinesSource: 'REQUIRED.md' })
  it('carries the decisions, the facts, only the touched areas\' paths and only the phase\'s rules', () => {
    expect(packet).toContain('- **Q1 — Where?** Answer: the header.')
    expect(packet).toContain('- the nav lists Home (apps/web/components/nav.tsx:12)')
    expect(packet).toContain('- apps/web/components/nav.tsx')
    expect(packet).not.toContain('apps/api/src/index.ts')
    expect(packet).not.toContain('docs/p1.md')
    expect(packet).toContain('Every route checks the session.')
    expect(packet).not.toContain('Validate with zod')
    expect(packet).toContain('The full guidelines are REQUIRED.md.')
    expect(packet.length).toBeLessThan(2000)
  })
  it('says when no rule is assigned', () => {
    expect(renderCompactPacket({ decisions: [], facts: [], files: [], areas: [], guidelines, rules: [] })).toContain('No rule is assigned to this phase.')
  })
})
