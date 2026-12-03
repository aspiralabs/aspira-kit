import { describe, expect, it } from 'vitest'
import type { Call } from '@aspiralabs/ai/spec-reviewer/lib/pipeline'
import { GROOMER_MARKER_PREFIX } from '@aspiralabs/ai/common/lib/groom-record'
import { exploreSchema, guardScope, mergeExplorations, tierAfterDraft, tierFor, writePipeline } from './writer.ts'
import { applySnapshotGaps, type Prepared } from './runner.ts'

// NOM-79: the spec writer reads the size tier from its exploration and runs the critic on XS/S.
const idea = `Add a My Recipes entry to the nav.\n\n${GROOMER_MARKER_PREFIX}2026-12-01\n\n### Decisions\n\n- **Q1 — Where does the entry go?** Answer: the header nav. Why: it is the main nav.\n`
const features = Array.from({ length: 7 }, (_, i) => `- [ ] F${i + 1}: The My Recipes nav entry, case ${i + 1}.`).join('\n')
const draft = `# My Recipes nav\n## Intent\nLet people reach their recipes.\n## Decisions\n- **Q1 — Where does the entry go?** Answer: the header nav. Why: it is the main nav.\n## Acceptance criteria\n### Features\n${features}\n- [ ] F8: Pulling down refreshes everything.\n## Out of scope\n- none\n`
const exploration = { facts: ['the header nav lists Home (apps/web/components/nav.tsx:12)'], constraints: [], questions: [], uiEvidence: [], gaps: [], touches: ['apps/web/components/nav.tsx', 'apps/web/components/nav.test.tsx'] }
const guidelines = 'REV-001 Check facts\nREV-014 Authorization\nREV-022 Acceptance'

describe('the size tier in the spec writer (NOM-79)', () => {
  it('accepts an exploration with or without touches, and merges them', () => {
    const { touches: _touches, ...without } = exploration
    expect(exploreSchema.parse(without).touches).toBeUndefined()
    expect(mergeExplorations([exploration, { ...without, touches: ['apps/web/app/layout.tsx'] }]).touches).toEqual([...exploration.touches, 'apps/web/app/layout.tsx'])
  })
  it('runs explore, draft and one critic on an XS idea, caps the Features at five and moves the invented one, and records the tier', async () => {
    const phases: string[] = []
    const prompts: Record<string, string> = {}
    const call: Call = async ({ phase, prompt }) => {
      phases.push(phase)
      prompts[phase] = prompt
      if (phase === 'explore') return exploration
      if (phase === 'draft') return { spec: draft, assumptions: [] }
      return { facts: [], findings: [], checks: [{ rule: 'REV-001/022', evidence: 'x' }], uiEvidence: ['list_components: NavItem'], gaps: [], edits: [], dispositions: [], unlinkedFeatures: [] }
    }
    const result = await writePipeline({ idea, guidelines, context: 'RUN PACKET (data):\nall 4000 paths', uiRequired: true, compact: { files: ['apps/web/components/nav.tsx', 'apps/api/src/x.ts'], readContext: 'SOURCE PACKET', indexContext: 'INDEX' } }, call)
    expect(phases).toEqual(['explore', 'draft', 'critic'])
    expect(result.sizeTier.tier).toBe('xs')
    expect(result.status).toBe('ready')
    expect(result.movedFeatures.map((f) => [f.id, f.reason])).toEqual([['F6', 'cap'], ['F7', 'cap'], ['F8', 'unlinked']])
    expect(result.spec).toContain('## Skipped / Follow-ups')
    expect(result.spec).not.toMatch(/^- \[ \] F8/m)
    // The draft and the critic build on the exploration without the run packet's path map.
    expect(prompts.draft).not.toContain('all 4000 paths')
    expect(prompts.critic).not.toContain('all 4000 paths')
    expect(prompts.critic).not.toContain('apps/api/src/x.ts')
    expect(prompts.critic).toContain('- apps/web/components/nav.tsx')
  })
  it('keeps the full path with --full-review, and never runs an XS review on a risky change', async () => {
    const phases: string[] = []
    const call: Call = async ({ phase }) => {
      phases.push(phase)
      if (phase === 'explore') return { ...exploration, touches: ['apps/web/app/api/recipes/route.ts'] }
      if (phase === 'draft') return { spec: draft, assumptions: [] }
      if (phase === 'synthesis') return { edits: [], dispositions: [] }
      return { facts: [], findings: [], checks: [], uiEvidence: [], gaps: [] }
    }
    const risky = await writePipeline({ idea, guidelines, context: '', uiRequired: false, size: 'xs' }, call)
    expect(risky.sizeTier.tier).toBe('m')
    expect(phases).toContain('research')
    expect(phases).not.toContain('critic')
    phases.length = 0
    const full = await writePipeline({ idea, guidelines, context: '', uiRequired: false, fullReview: true }, call)
    expect(full.sizeTier.tier).toBe('l')
    expect(phases.filter((phase) => !['explore', 'draft'].includes(phase)).length).toBeGreaterThanOrEqual(8)
  })
  it('passes an m or l spec through the scope guard unchanged', () => {
    expect(guardScope(draft, 'm', idea).moved).toEqual([])
    expect(guardScope(draft, 'l', idea).spec).toBe(draft)
  })
  it('records a decision that adds scope as a follow-up in the spec under --take-recommended, never taken', () => {
    const decision = { id: 'C1', question: 'Add pull-to-refresh?', options: ['Yes', 'No'], recommended: 'Yes', reasoning: 'common', whyYours: 'scope', decidedBy: 'open' as const, answer: null, addsScope: true }
    const result = { status: 'needs-author', authorDecisions: [decision], followUps: [], spec: draft } as unknown as Parameters<typeof applySnapshotGaps>[0]
    applySnapshotGaps(result, { takeRecommended: true } as Prepared)
    expect(result.status).toBe('ready')
    expect(result.authorDecisions).toEqual([])
    expect(result.spec).toContain('- C1 — Add pull-to-refresh? Recommended: Yes. Not taken')
  })
})

describe('an exploration without touches (NOM-79 speed)', () => {
  const { touches: _touches, ...without } = exploration
  it('sizes the change from the draft\'s blast radius before falling back to the full path', () => {
    const first = tierFor({ idea }, without)
    expect(first.tier).toBe('l')
    const sized = tierAfterDraft({ idea }, without, `${draft}\n## Blast radius\n- \`apps/web/components/nav.tsx\`\n- Excluded:\n  - \`apps/web/lib/auth.ts\`\n`, first)
    expect(sized.tier).toBe('xs')
    expect(sized.reasons[0]).toContain("draft's blast radius")
    // No blast radius either: the full path, as before.
    expect(tierAfterDraft({ idea }, without, draft, first).tier).toBe('l')
    // An exploration that listed touches keeps its own tier.
    const own = tierFor({ idea }, exploration)
    expect(tierAfterDraft({ idea }, exploration, `${draft}\n## Blast radius\n- \`a/b.ts\`\n`, own)).toBe(own)
  })
})

describe('the risk floor in the spec writer (NOM-79 follow-up)', () => {
  const { touches: _touches, ...without } = exploration
  const blast = `${draft}\n## Blast radius\n- \`apps/web/components/nav.tsx\`\n`
  it('reads explore\'s flagged risks as a floor and merges them across areas', () => {
    expect(exploreSchema.parse({ ...exploration, risks: ['api'] }).risks).toEqual(['api'])
    expect(() => exploreSchema.parse({ ...exploration, risks: ['payments'] })).toThrow()
    expect(mergeExplorations([{ ...exploration, risks: ['api'] }, { ...exploration, risks: ['api', 'schema'] }]).risks).toEqual(['api', 'schema'])
    expect(mergeExplorations([exploration]).risks).toBeUndefined()
    expect(tierFor({ idea }, { ...exploration, risks: ['api'] }).tier).toBe('m')
  })
  it('ignores the idea\'s risk words when explore listed touches, and reads them on the blast-radius fallback', () => {
    const risky = `${idea}\nAdd a new API endpoint for it.`
    expect(tierFor({ idea: risky }, exploration).tier).toBe('xs')
    const sized = tierAfterDraft({ idea: risky }, without, blast, tierFor({ idea: risky }, without))
    expect(sized.tier).toBe('m')
    expect(sized.reasons.join('; ')).toMatch(/from idea keywords/)
    expect(tierAfterDraft({ idea }, without, blast, tierFor({ idea }, without)).tier).toBe('xs')
  })
})
