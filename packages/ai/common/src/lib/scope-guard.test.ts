import { describe, expect, it } from 'vitest'
import { addSkipped, checkBusinessSpec, featureLinked, guardFeatures, specFeatures } from './spec.ts'
import { decisionSchema, followUpLine, takeRecommendedGuarded, type DecisionRecord } from './decisions.ts'

const spec = (n: number, extra = '') => `# Nav\n## Intent\nAdd a My Recipes entry.\n## Acceptance criteria\n### Features\n${Array.from({ length: n }, (_, i) => `- [ ] F${i + 1}: The My Recipes nav entry case ${i + 1}.\n  - detail ${i + 1}`).join('\n')}\n${extra}## Out of scope\n- nothing\n`

describe('the Feature cap and scope guard (NOM-79)', () => {
  it('moves the Features past the cap, with their detail, under ## Skipped / Follow-ups before ## Out of scope', () => {
    const { spec: guarded, moved } = guardFeatures(spec(7), { cap: 5 })
    expect(specFeatures(guarded).items.map((item) => item.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5'])
    expect(moved.map((item) => [item.id, item.reason])).toEqual([['F6', 'cap'], ['F7', 'cap']])
    expect(guarded).not.toContain('detail 6')
    expect(guarded.indexOf('## Skipped / Follow-ups')).toBeLessThan(guarded.indexOf('## Out of scope'))
    expect(guarded).toMatch(/- F6: The My Recipes nav entry case 6\. \(over the Feature cap/)
    expect(checkBusinessSpec(guarded)).toEqual([])
  })
  it('leaves a spec at or under the cap, and an uncapped tier, alone', () => {
    expect(guardFeatures(spec(5), { cap: 5 }).moved).toEqual([])
    expect(guardFeatures(spec(12), { cap: null }).moved).toEqual([])
  })
  it('moves a Feature the critic named, and one with nothing in common with the groomed idea', () => {
    const invented = spec(2).replace('- [ ] F2: The My Recipes nav entry case 2.', '- [ ] F2: Pulling down refreshes everything.')
    const { spec: guarded, moved } = guardFeatures(invented, { cap: 5, reference: 'Add a My Recipes entry to the nav.' })
    expect(moved).toEqual([{ id: 'F2', description: 'Pulling down refreshes everything.', reason: 'unlinked' }])
    expect(guarded).toContain('(not traced to the groomed done list or Decisions')
    expect(guardFeatures(spec(3), { cap: 5, unlinked: ['F3'] }).moved.map((item) => item.id)).toEqual(['F3'])
  })
  it('never moves every Feature', () => {
    const { spec: guarded } = guardFeatures(spec(2), { cap: 5, unlinked: ['F1', 'F2'] })
    expect(specFeatures(guarded).items.map((item) => item.id)).toEqual(['F1'])
  })
  it('links a Feature that names a decision id or shares a word with the idea', () => {
    expect(featureLinked('Implements Q3', 'nothing alike')).toBe(true)
    expect(featureLinked('Recipes appear in the header', 'my recipe list')).toBe(true)
    expect(featureLinked('Analytics events fire', 'my recipe list')).toBe(false)
  })
  it('appends to an existing ## Skipped / Follow-ups section', () => {
    const once = addSkipped('# X\n', ['- a'])
    expect(addSkipped(once, ['- b'])).toBe('# X\n\n## Skipped / Follow-ups\n\n- a\n- b\n')
  })
})

describe('addsScope and take-recommended (NOM-79)', () => {
  const base = { question: 'Add pull-to-refresh?', options: ['Yes', 'No'], recommended: 'Yes', reasoning: 'it is common', whyYours: 'it is product scope' }
  it('parses a decision with and without addsScope (backward compatible)', () => {
    expect(decisionSchema.parse(base).addsScope).toBeUndefined()
    expect(decisionSchema.parse({ ...base, addsScope: true }).addsScope).toBe(true)
  })
  it('takes an open decision as recommended, but records one that adds scope as a follow-up', () => {
    const open: DecisionRecord[] = [{ ...base, id: 'S4-1', decidedBy: 'open', answer: null, addsScope: true }, { ...base, question: 'Label?', id: 'R1', decidedBy: 'open', answer: null }, { ...base, question: 'Kept?', id: 'R2', decidedBy: 'author', answer: 'No' }]
    const { decisions, followUps } = takeRecommendedGuarded(open)
    expect(followUps.map((d) => d.id)).toEqual(['S4-1'])
    expect(decisions.map((d) => [d.id, d.decidedBy, d.answer])).toEqual([['R1', 'agent', 'Yes'], ['R2', 'author', 'No']])
    expect(followUpLine(followUps[0]!)).toBe('- S4-1 — Add pull-to-refresh? Recommended: Yes. Not taken: it adds scope the idea did not ask for; a follow-up for the author.')
  })
})
