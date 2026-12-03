// NOM-79 speed: the planner's prompts on a fixture shaped like the NOM-79 benchmark (a nav-label change in
// apps/web whose spec references pull schema, auth policy and API helpers into the source packet). The
// "before" prompts are assembled exactly as kit 0.20.3 did (full guidelines, every selected file inlined
// whole, every linked guideline page in full, the full research again on each repair); "after" is what
// the planner sends now. The sizes are logged and printed in NOTES.md.
import { describe, expect, it } from 'vitest'
import { evidencePacket, packetIndex, sourcePacket, sourcePacketIndex, exploreAreas, packetSelection } from '@aspiralabs/ai/common/lib/repository'
import { packetWithoutMap, renderPacket } from '@aspiralabs/ai/common/lib/packet'
import { planContext, planFocus, planningPrompt, planningRules, repairContext, repairPrompt, researchPrompt, type GuidelinePage, type PlanRepository } from './runner.ts'
import { researchInstructions, planningInstructions, repairInstructions } from './prompts.ts'
import { validPlan } from './fixtures.test-helper.ts'
import type { Research } from './plan.ts'

const lines = (n: number, label: string) => Array.from({ length: n }, (_, i) => `export const ${label}${i} = '${label} line ${i} with a realistic amount of source text in it' // ${'x'.repeat(30)}`).join('\n')

const files = new Map<string, string>([
  ['apps/web/components/nav/main-nav.tsx', `import { authConfig } from '@/lib/auth/auth.config'\nimport { apiFetch } from '@/lib/api/api-fetcher'\nimport { publicRecipe } from '@/lib/moderation/public-recipe'\nimport { cursor } from '@/lib/api/cursor'\nimport { route } from '@/lib/api/better-route'\nimport { spec } from '@/lib/api/openapi'\n${lines(180, 'nav')}\nexport const LINKS = [{ label: 'Recipes', href: '/recipes' }]`],
  ['apps/web/components/nav/main-nav.test.tsx', lines(90, 'navTest')],
  ['apps/web/lib/auth/auth.config.ts', lines(301, 'auth')],
  ['apps/web/lib/api/api-fetcher.ts', lines(520, 'fetcher')],
  ['apps/web/lib/moderation/public-recipe.ts', lines(313, 'moderation')],
  ['apps/web/lib/api/cursor.ts', lines(160, 'cursor')],
  ['apps/web/lib/api/better-route.ts', lines(200, 'route')],
  ['apps/web/lib/api/openapi.ts', lines(240, 'openapi')],
  ['apps/web/prisma/schema.prisma', lines(400, 'model')],
  ['apps/ios/Recipes/Nav/TabBar.swift', lines(150, 'tab')],
  ['apps/ios/Recipes/Nav/TabBarTests.swift', lines(60, 'tabTest')],
  ...Array.from({ length: 3000 }, (_, i) => [`apps/web/other/file-${i}.ts`, 'export {}'] as [string, string]),
])

const spec = `# My Recipes nav entry\n## Intent\nRename the Recipes nav entry to My Recipes on web and iOS.\n## Acceptance criteria\n### Features\n- [ ] F1: The web nav shows "My Recipes" (\`apps/web/components/nav/main-nav.tsx:187\`).\n- [ ] F2: The iOS tab bar shows "My Recipes".\n## Blast radius\n- \`apps/web/components/nav/main-nav.tsx\`\n- \`apps/ios/Recipes/Nav/TabBar.swift\`\n- Excluded:\n  - \`apps/web/lib/auth/auth.config.ts\`\n`

const RULES = 24
const guidelines = `# Required engineering guidelines\n\nThese rules bind every change. ${'Context prose. '.repeat(200)}\n\n| Area | Page |\n| --- | --- |\n${Array.from({ length: 8 }, (_, i) => `| Area ${i} | [Topic ${i}](https://app.notion.com/p/${String(i).repeat(32).slice(0, 32)}) |`).join('\n')}\n\n${Array.from({ length: RULES }, (_, i) => `## REV-${String(i + 1).padStart(3, '0')} Rule ${i + 1}\n\n${i % 6 === 0 ? 'Every change ships with tests and a verification run. ' : ''}${'Rule text that explains the rule with examples and edge cases. '.repeat(18)}`).join('\n\n')}\n`
const pages: GuidelinePage[] = Array.from({ length: 8 }, (_, i) => ({ source: `https://app.notion.com/p/${String(i).repeat(32).slice(0, 32)}`, markdown: `# Topic ${i}\n\n${'Topic page text with rules and examples. '.repeat(300)}` }))
const instructions = `SOURCE AGENTS.md\n${'Repository instruction text. '.repeat(120)}`

const repo = {
  files, tracked: new Set(files.keys()), commit: 'c0ffee', dirty: false, gaps: [], instructions, tools: {},
  packet: (s: string) => evidencePacket(s, files), packetIndex: (s: string) => packetIndex(s, files), areas: (s: string, focus?: readonly string[]) => exploreAreas(s, files, 4, focus),
  sourcePacket: (s: string, o?: Parameters<typeof sourcePacket>[2]) => sourcePacket(s, files, o), sourcePacketIndex: (s: string, o?: Parameters<typeof sourcePacketIndex>[2]) => sourcePacketIndex(s, files, o),
} as unknown as PlanRepository
const prepared = { spec, specPath: 'spec.reviewed/spec.reviewed.md', guidelines, guidelinesPath: '/work/knowledge/REQUIRED.md', repo }
const runPacket = renderPacket({ files: [...files.keys()], aspira: { app: 'apps/web', gates: [{ command: 'pnpm test' }] }, ticketFiles: [], knowledgeDir: '/work/knowledge' })

const allRules = Array.from({ length: RULES }, (_, i) => `REV-${String(i + 1).padStart(3, '0')}`)
const research: Research = {
  facts: Array.from({ length: 30 }, (_, i) => `Fact ${i} about the nav (apps/web/components/nav/main-nav.tsx:${180 + (i % 5)})`),
  checks: allRules.map((rule) => ({ rule, evidence: `${rule} applies to the nav label change through main-nav.tsx:187.` })),
  gaps: [], decisions: [],
  touches: [{ path: 'apps/web/components/nav/main-nav.tsx', operation: 'modify', symbols: ['LINKS'], lines: '187-187', why: 'rename' }, { path: 'apps/ios/Recipes/Nav/TabBar.swift', operation: 'modify', symbols: ['tabs'], lines: '10-20', why: 'rename' }],
}

/** kit 0.20.3's planContext: full guidelines, instructions and the whole evidence packet (or its index). */
const before = (source: 'packet' | 'index') => `RUN PACKET (data):\n${runPacket}\n\nBUSINESS SPEC (${prepared.specPath}):\n${spec}\n\nREQUIRED GUIDELINES:\n${guidelines}\n\nREPOSITORY INSTRUCTIONS:\n${instructions}\n\n${source === 'packet' ? evidencePacket(spec, files) : packetIndex(spec, files)}`
const fullPages = `\n\nGUIDELINE PAGES READ DURING RESEARCH (full text):\n${pages.map((page) => `SOURCE ${page.source}\n${page.markdown}`).join('\n\n')}`
const kb = (text: string) => Math.round(text.length / 1024)

describe('NOM-79 speed: planner prompt sizes before and after (bytes; logged)', () => {
  const focus = planFocus(spec)
  const after = `RUN PACKET (data):\n${packetWithoutMap(runPacket, '/work/packet.md')}\n\n`
  const sizes = {
    explore: { before: before('packet').length + 200, after: (after + planContext(prepared, { source: 'packet', rules: [], focus: exploreAreas(spec, files, 4, focus)[0]!.files })).length + 200 },
    research: { before: researchPrompt(before('packet'), researchInstructions).length, after: researchPrompt(after + planContext(prepared, { source: 'packet', focus }), researchInstructions).length },
    planning: { before: `${before('index')}\n\nRESEARCH:\n${JSON.stringify(research)}${fullPages}\n\n${planningInstructions}`.length, after: planningPrompt(after + planContext(prepared, { source: 'index', rules: planningRules(guidelines, research), focus }), research, planningInstructions, pages.map((page) => ({ ...page, markdown: '' })), [], guidelines).length },
    repair: { before: `${before('index')}\n\nRESEARCH:\n${JSON.stringify(research)}${fullPages}\n\nPREVIOUS PLAN:\n${JSON.stringify(validPlan())}\n\nPLAN CHECKS:\n- Uncovered guideline: REV-002\n\n${repairInstructions}`.length, after: repairPrompt(after + repairContext(prepared, ['Uncovered guideline: REV-002']), research, validPlan(), ['Uncovered guideline: REV-002'], repairInstructions, pages.map((page) => ({ ...page, markdown: '' }))).length },
  }

  it('cuts every planner phase prompt by more than half, and logs the numbers', () => {
    console.log(`planner prompt KB (before -> after): ${Object.entries(sizes).map(([phase, size]) => `${phase} ${kb('x'.repeat(size.before))} -> ${kb('x'.repeat(size.after))}`).join('; ')}`)
    for (const size of Object.values(sizes)) expect(size.after).toBeLessThan(size.before / 2)
  })

  it('inlines only the touched files and their tests; the irrelevant selections are named, not inlined', () => {
    const packet = sourcePacket(spec, files, { focus })
    expect(packetSelection(spec, files).ordered).toContain('apps/web/lib/auth/auth.config.ts')
    expect(packet).toContain('SOURCE apps/web/components/nav/main-nav.tsx (')
    expect(packet).toContain('SOURCE apps/web/components/nav/main-nav.test.tsx (')
    expect(packet).toContain('SOURCE apps/ios/Recipes/Nav/TabBar.swift (')
    expect(packet).not.toContain('SOURCE apps/web/lib/auth/auth.config.ts')
    expect(packet).toContain('- apps/web/lib/auth/auth.config.ts (301 lines)')
    expect(packet).toContain('- apps/web/lib/api/api-fetcher.ts (520 lines)')
    expect(packet.length).toBeLessThan(60_000 + 4_000)
  })
})
