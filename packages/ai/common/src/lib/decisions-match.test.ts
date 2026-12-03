import { describe, expect, it } from 'vitest'
import { applyAnswers, decisionSchema, resolveOption, type DecisionRecord } from './decisions.ts'
import { groomDecisionSchema } from './groom-record.ts'

// KIT-98: NOM-11's fix subagent rebuilt seven settled decision records with the option text in other words;
// "recommended must be one of the options" refused each one and all seven were asked again in chat. An option
// is now named by its exact text, its text with case, quotes, punctuation and spacing aside, its number or
// letter, or a paraphrase that picks exactly one option. Ambiguous or unrelated text is still refused.
const options = [
  'Leave the reference out of the export',
  'Show it as an unavailable reference with no title',
  'Show the original recipe title',
]
const decision = (recommended: string) => ({
  question: 'How should a reference to another author\'s recipe that is not publicly visible be represented?',
  options,
  recommended,
  reasoning: 'it matches isPubliclyVisible',
  whyYours: 'it decides what an export reveals',
})

describe('resolveOption (KIT-98)', () => {
  it('resolves a paraphrase of option 2 to option 2', () => {
    expect(resolveOption(options, 'show as an unavailable reference without a title')).toBe(1)
    expect(resolveOption(options, 'Unavailable reference, no title')).toBe(1)
  })
  it('resolves the option number, "option 2", a letter and normalized text', () => {
    expect([resolveOption(options, '2'), resolveOption(options, 'option 2'), resolveOption(options, 'Option #2'), resolveOption(options, 'O2'), resolveOption(options, 'b'), resolveOption(options, 'Option B')]).toEqual([1, 1, 1, 1, 1, 1])
    expect(resolveOption(options, '2. Show it as an unavailable reference with no title')).toBe(1)
    expect(resolveOption(options, '  "show it as an UNAVAILABLE reference, with no title."  ')).toBe(1)
  })
  it('refuses ambiguous, unrelated and out-of-range text', () => {
    // "show" and "title" fit options 2 and 3 alike.
    expect(resolveOption(options, 'show the title')).toBe(-1)
    expect(resolveOption(options, 'Encrypt the export with a passphrase')).toBe(-1)
    expect(resolveOption(options, '4')).toBe(-1)
    expect(resolveOption(options, '2. Show the original recipe title')).toBe(-1)
    expect(resolveOption(['A', 'B'], 'b')).toBe(1)
    expect(resolveOption(['Keep forever', 'Keep forever but archive'], 'keep')).toBe(-1)
  })
})

describe('decisionSchema with a paraphrased recommended (KIT-98)', () => {
  it('accepts a recommended that paraphrases option 2 and records option 2\'s own text', () => {
    const parsed = decisionSchema.safeParse(decision('show as an unavailable reference without a title'))
    expect(parsed.success && parsed.data.recommended).toBe(options[1])
  })
  it('accepts "option 2" and "2"', () => {
    for (const value of ['option 2', '2']) expect(decisionSchema.parse(decision(value)).recommended).toBe(options[1])
  })
  it('still refuses an ambiguous or unrelated recommended', () => {
    for (const value of ['show the title', 'Encrypt the export']) {
      const parsed = decisionSchema.safeParse(decision(value))
      expect(parsed.success).toBe(false)
      if (!parsed.success) expect(parsed.error.issues[0]!.message).toBe('recommended must be one of the options')
    }
  })
  it('the groomer\'s schema resolves the same way', () => {
    const groomed = { ...decision('option 2'), id: 'Q1', branch: 'data', facts: [], decidedBy: 'open', answer: null }
    expect(groomDecisionSchema.parse(groomed).recommended).toBe(options[1])
    expect(groomDecisionSchema.safeParse({ ...groomed, recommended: 'show the title' }).success).toBe(false)
  })
})

describe('a rebuilt decision record keeps the prior answer (KIT-98)', () => {
  it('reads an author tick on option 2 into a record whose options are worded differently', () => {
    const rebuilt: DecisionRecord = { ...decisionSchema.parse(decision('Show the original recipe title')), id: 'D1', decidedBy: 'open', answer: null }
    const reworded = { ...rebuilt, options: ['Omit the reference from the export', 'Show it as an unavailable reference without a title', 'Show the original recipe title'] }
    const [kept] = applyAnswers([reworded], [{ id: 'D3', question: rebuilt.question, answer: 'Show it as an unavailable reference with no title' }])
    expect(kept).toMatchObject({ decidedBy: 'author', answer: 'Show it as an unavailable reference without a title' })
  })
  it('keeps an agent-taken decision the agent\'s when the tick names the same option in other words', () => {
    const taken: DecisionRecord = { ...decisionSchema.parse(decision(options[1]!)), id: 'D1', decidedBy: 'agent', answer: options[1]! }
    const [kept] = applyAnswers([taken], [{ id: 'D1', question: taken.question, answer: 'show as an unavailable reference without a title' }])
    expect(kept).toMatchObject({ decidedBy: 'agent', answer: options[1] })
  })
})
