import { describe, expect, it } from 'vitest'
import { takeDecisions } from '#build-feature/decisions.ts'

// KIT-98: a step (or the fix subagent) that rebuilds a decision with its recommended in other words, or as
// "option 2", has its decision taken, not asked again in chat with "recommended must be one of the options".
const record = (recommended: string) => ({
  id: 'D1',
  question: 'Which title does a publicly visible reference show?',
  options: ['The title the author gave it when the export ran', 'The title the recipe had when it was first saved'],
  recommended,
  reasoning: 'the export reflects the recipe as it is now',
  whyYours: 'it decides what a reader of the export sees',
  decidedBy: 'agent',
  answer: recommended,
})

describe('the driver reads a paraphrased recommended as its option (KIT-98)', () => {
  it('takes a decision whose recommended paraphrases option 1, and one that says "option 2", with the option\'s own text', () => {
    const { taken, asks } = takeDecisions('planner', 'run-1', [record('the title the author gave it at export time'), { ...record('option 2'), id: 'D2' }])
    expect(asks).toEqual([])
    expect(taken.map((item) => [item.decision.recommended, item.decision.answer])).toEqual([
      ['The title the author gave it when the export ran', 'The title the author gave it when the export ran'],
      ['The title the recipe had when it was first saved', 'The title the recipe had when it was first saved'],
    ])
  })
  it('still asks a decision whose recommended could be either option', () => {
    const { taken, asks } = takeDecisions('planner', 'run-1', [record('the title')])
    expect(taken).toEqual([])
    expect(asks[0]!.question).toContain('recommended must be one of the options')
  })
})
