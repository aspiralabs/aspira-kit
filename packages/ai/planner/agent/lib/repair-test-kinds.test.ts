// NOM-79 round 2, candidate-3: the S research-plan wrote only unit tests ("Missing integration tests"), and
// its one correction pass added integration cases T3/T4 and the P1 change that creates their file but
// left P1.testIds without them, so the merged plan failed six checks instead of one and was discarded.
// The shapes below follow that run (a web tests task P1 for F1, an iOS tests task P3 for F2), shrunk.

import { describe, expect, it } from 'vitest'
import { applyRepairPatch, planPatchSchema, planSchema, validatePlan, type Plan } from './plan.ts'
import { planningInstructions, researchInstructions } from './prompts.ts'
import { missingTestKindHint, repairPrompt, researchPlanPrompt, TEST_KINDS_RULE } from './runner.ts'

const spec = '# Saved\n## Acceptance criteria\n### Features\n- [ ] F1: The web header links to Saved.\n- [ ] F2: The iOS tab bar has a Saved tab that lists cookbooks.\n'
const files = new Map([
  ['web/header.tsx', 'export const items = []\n'],
  ['web/header.test.tsx', 'test("header", () => {})\n'],
  ['web/api/cookbooks.ts', 'export function mine() {}\n'],
  ['ios/TabBar.swift', 'enum Tab {}\n'],
  ['ios/TabBarTests.swift', 'final class TabBarTests {}\n'],
  ['package.json', '{"scripts":{"test":"vitest run"}}'],
])

const change = (operation: 'create' | 'modify', path: string, cite: string) => ({ operation, path, symbols: ['cases'], instructions: 'Add the cases.', evidence: [cite] })

/** The research-plan's plan: unit cases only. */
function unitOnlyPlan(): Plan {
  return planSchema.parse({
    summary: 'A Saved shortcut on web and iOS.',
    tasks: [
      { id: 'P1', title: 'Web tests', kind: 'tests', featureIds: ['F1'], dependsOn: [], testIds: ['T1'], changes: [change('modify', 'web/header.test.tsx', 'web/header.test.tsx:1')], commands: ['pnpm test'], outcome: 'Fails first.' },
      { id: 'P2', title: 'Web header', kind: 'implementation', featureIds: ['F1'], dependsOn: ['P1'], testIds: ['T1'], changes: [change('modify', 'web/header.tsx', 'web/header.tsx:1')], commands: ['pnpm test'], outcome: 'Saved link.' },
      { id: 'P3', title: 'iOS tests', kind: 'tests', featureIds: ['F2'], dependsOn: [], testIds: ['T2'], changes: [change('modify', 'ios/TabBarTests.swift', 'ios/TabBarTests.swift:1')], commands: ['xcodebuild test'], outcome: 'Fails first.' },
      { id: 'P4', title: 'iOS tab', kind: 'implementation', featureIds: ['F2'], dependsOn: ['P3'], testIds: ['T2'], changes: [change('modify', 'ios/TabBar.swift', 'ios/TabBar.swift:1')], commands: ['xcodebuild test'], outcome: 'Saved tab.' },
      { id: 'P5', title: 'Verify', kind: 'verification', featureIds: ['F1', 'F2'], dependsOn: ['P1', 'P2', 'P3', 'P4'], testIds: ['T1', 'T2'], changes: [], commands: ['pnpm test'], outcome: 'All pass.' },
    ],
    tests: [
      { id: 'T1', kind: 'unit', path: 'web/header.test.tsx', featureIds: ['F1'], setup: 'Render the header.', action: 'Read the links.', assertions: ['Saved links to /cookbooks.'] },
      { id: 'T2', kind: 'unit', path: 'ios/TabBarTests.swift', featureIds: ['F2'], setup: 'The tab enum.', action: 'List the tabs.', assertions: ['Saved is a tab.'] },
    ],
    checks: [], decisions: [], gaps: [],
  })
}

const integration = (id: string) => ({ id, kind: 'integration', path: 'web/tests/integration/saved.test.ts', featureIds: ['F1', 'F2'], setup: 'A signed-in user with a cookbook.', action: 'GET the cookbooks the Saved tab reads.', assertions: ['The contract is unchanged.'] })
const p1WithFile = { ...unitOnlyPlan().tasks[0]!, changes: [...unitOnlyPlan().tasks[0]!.changes, change('create', 'web/tests/integration/saved.test.ts', 'web/api/cookbooks.ts:1')] }
const verifyWithAll = { ...unitOnlyPlan().tasks[4]!, testIds: ['T1', 'T2', 'T3', 'T4'] }

describe('S plans need an integration test (NOM-79 round 2, candidate-3)', () => {
  it('fails a unit-only S plan with the validator message the prompts quote', () => {
    expect(validatePlan(unitOnlyPlan(), spec, files, new Set(files.keys()), { tier: 's' })).toEqual(['Missing integration tests'])
    expect(validatePlan(unitOnlyPlan(), spec, files, new Set(files.keys()), { tier: 'xs' })).toEqual([])
  })

  it('states the rule in the S research-plan prompt, after the test rules of its planning instructions', () => {
    const prompt = researchPlanPrompt({ context: 'CONTEXT', researchInstructions, planningInstructions })
    expect(prompt).toContain(TEST_KINDS_RULE)
    expect(prompt.indexOf(TEST_KINDS_RULE)).toBeGreaterThan(prompt.indexOf('Include separate unit and integration cases'))
    expect(TEST_KINDS_RULE).toMatch(/on S, M and L .* at least one case of kind "unit" AND at least one of kind "integration"; only XS is exempt/)
    expect(TEST_KINDS_RULE).toContain('may pin an unchanged contract a changed surface relies on')
  })

  it('reproduces the candidate-3 repair: the cases and their file but no testIds link fail more checks than before', () => {
    // The plain merge (no link filled): what the loop measured, five problems for one here, six in the run.
    const plain = planSchema.parse({ ...unitOnlyPlan(), tasks: [p1WithFile, ...unitOnlyPlan().tasks.slice(1, 4), verifyWithAll], tests: [...unitOnlyPlan().tests, integration('T3'), integration('T4')] })
    expect(validatePlan(plain, spec, files, new Set(files.keys()), { tier: 's' })).toEqual([
      'Test task changes a non-test target: P1/web/tests/integration/saved.test.ts',
      'Implementation P2 needs an earlier test dependency for F1',
      'Implementation P4 needs an earlier test dependency for F2',
      'Test case has no writing task: T3',
      'Test case has no writing task: T4',
    ])
  })

  it('links a patched case to the one tests task that writes its file, and leaves featureIds and dependencies to the validator', () => {
    const patch = planPatchSchema.parse({ tasks: [p1WithFile, verifyWithAll], tests: [integration('T3'), integration('T4')] })
    const merged = applyRepairPatch(unitOnlyPlan(), patch)
    expect(merged.tasks[0]!.testIds).toEqual(['T1', 'T3', 'T4'])
    expect(merged.tasks[0]!.featureIds).toEqual(['F1'])
    expect(validatePlan(merged, spec, files, new Set(files.keys()), { tier: 's' })).toEqual([
      'Test features absent from writing task: P1',
      'Test features absent from writing task: P1',
      'Implementation P4 needs an earlier test dependency for F2',
    ])
  })

  it('keeps a repair that follows the hint (features on the writing task, the dependency) even when it forgets testIds', () => {
    const p1 = { ...p1WithFile, featureIds: ['F1', 'F2'] }
    const p4 = { ...unitOnlyPlan().tasks[3]!, dependsOn: ['P1', 'P3'] }
    const merged = applyRepairPatch(unitOnlyPlan(), planPatchSchema.parse({ tasks: [p1, p4, verifyWithAll], tests: [integration('T3'), integration('T4')] }))
    expect(validatePlan(merged, spec, files, new Set(files.keys()), { tier: 's' })).toEqual([])
  })

  it('links nothing when two tests tasks write the file, or when the case is already listed', () => {
    const p3 = { ...unitOnlyPlan().tasks[2]!, changes: [...unitOnlyPlan().tasks[2]!.changes, change('create', 'web/tests/integration/saved.test.ts', 'web/api/cookbooks.ts:1')] }
    const ambiguous = applyRepairPatch(unitOnlyPlan(), planPatchSchema.parse({ tasks: [p1WithFile, p3], tests: [integration('T3')] }))
    expect(ambiguous.tasks.filter((task) => task.testIds.includes('T3')).map((task) => task.id)).toEqual([])
    const listed = applyRepairPatch(unitOnlyPlan(), planPatchSchema.parse({ tasks: [{ ...p1WithFile, testIds: ['T1', 'T3'] }], tests: [integration('T3')] }))
    expect(listed.tasks[0]!.testIds).toEqual(['T1', 'T3'])
  })

  it('tells the correction pass every link a new case needs, only when a test kind is missing', () => {
    const hint = missingTestKindHint(['Missing integration tests'])
    expect(hint).toContain('ADDING THE MISSING INTEGRATION TEST')
    expect(hint).toContain('new id in its testIds')
    expect(hint).toContain("case's Feature ids in its featureIds")
    expect(hint).toContain('depend on that tests task')
    expect(hint).toContain("verification task's testIds")
    expect(missingTestKindHint(['Missing unit tests', 'Missing integration tests'])).toContain('UNIT AND INTEGRATION')
    expect(missingTestKindHint(['Uncovered guideline: REV-002'])).toBe('')
    const research = { facts: [], checks: [], gaps: [], decisions: [] } as unknown as Parameters<typeof repairPrompt>[1]
    expect(repairPrompt('CONTEXT', research, unitOnlyPlan(), ['Missing integration tests'], 'REPAIR')).toContain(`- Missing integration tests${hint}\n\nREPAIR`)
    expect(repairPrompt('CONTEXT', research, unitOnlyPlan(), ['Uncovered guideline: REV-002'], 'REPAIR')).not.toContain('ADDING THE MISSING')
  })
})
