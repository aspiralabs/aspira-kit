import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { files, spec, validPlan } from './fixtures.test-helper.ts'
import { runLocal, type LocalResult } from './local.ts'
import { litePlanSchema, litePlanToPlan, validatePlan } from './plan.ts'
import { assessPlan, planIssues, ticketFolderFor, uncoveredRules } from './runner.ts'
import { planTier, planningRuleIds, repairRoundsFor, specWriterHandoff } from './tier.ts'
import { writeSnapshot } from './snapshot.test-helper.ts'

// NOM-79: the XS planner reuses the spec writer's exploration and builds a flat plan by code.
const exec = promisify(execFile)
const lite = litePlanSchema.parse({
  summary: 'Save an item once.',
  files: [{ operation: 'modify', path: 'src/items.ts', symbols: ['save'], featureIds: ['F1'], instructions: 'Persist by unique key.', evidence: ['src/items.ts:1'] }],
  tests: [{ path: 'tests/items.test.ts', featureIds: ['F1'], setup: 'Stub persistence.', action: 'Save twice.', assertions: ['One create.'], evidence: ['tests/example.test.ts:1'] }],
  testCommands: ['pnpm test tests/items.test.ts'],
  verifyCommands: ['pnpm test', 'pnpm lint'],
})

describe('the lite plan (NOM-79)', () => {
  it('becomes a valid plan: one tests task, one implementation task after it, one verification task last', () => {
    const plan = litePlanToPlan(lite, new Set(files.keys()))
    expect(plan.tasks.map((task) => [task.id, task.kind, task.dependsOn])).toEqual([['P1', 'tests', []], ['P2', 'implementation', ['P1']], ['P3', 'verification', ['P1', 'P2']]])
    expect(plan.tests).toEqual([{ id: 'T1', kind: 'unit', path: 'tests/items.test.ts', featureIds: ['F1'], setup: 'Stub persistence.', action: 'Save twice.', assertions: ['One create.'] }])
    expect(plan.tasks[0]!.changes[0]).toMatchObject({ operation: 'create', path: 'tests/items.test.ts' })
    // xs needs one test per Feature, not a unit and an integration test each.
    expect(validatePlan(plan, spec, files, new Set(files.keys()), { tier: 'xs' })).toEqual([])
    expect(validatePlan(plan, spec, files)).toEqual(['Missing integration tests'])
  })
  it('records the guideline checks as n/a by tier on xs instead of failing Uncovered guideline', () => {
    const plan = litePlanToPlan(lite, new Set(files.keys()))
    const args = { spec, guidelines: 'REV-001 Inspect\nTEST-001 Tests first', repo: { gaps: [], files, tracked: new Set(files.keys()) }, research: { facts: [], checks: [], gaps: [], decisions: [] }, phaseErrors: [], uiRequired: false, reads: [], cancelled: false }
    const xs = assessPlan({ ...args, plan, tier: 'xs' })
    expect(xs.status).toBe('ready')
    expect(plan.checks.map((check) => check.rule)).toEqual(['REV-001', 'TEST-001'])
    expect(plan.checks[0]!.evidence).toMatch(/^n\/a by tier/)
    expect(assessPlan({ ...args, plan: litePlanToPlan(lite, new Set(files.keys())), tier: 'm' }).problems).toContain('Uncovered guideline: REV-001')
  })
})

describe('the planner tier (NOM-79)', () => {
  const recorded = { decision: { tier: 'xs' as const, floor: null, reasons: ['2 files'] }, exploration: null }
  it('reuses the spec writer\'s tier, lets --size override it but never below a risk floor, and --full-review makes it l', () => {
    expect(planTier(spec, recorded)).toMatchObject({ tier: 'xs', source: 'spec-writer' })
    expect(planTier(spec, recorded, 'm').tier).toBe('m')
    expect(planTier(spec, { decision: { tier: 'm', floor: 'm', reasons: [] }, exploration: null }, 'xs').tier).toBe('m')
    expect(planTier(spec, recorded, undefined, true).tier).toBe('l')
    // No spec-writer record and no blast radius: the full path, as before tiers.
    expect(planTier(spec, { decision: null, exploration: null })).toMatchObject({ tier: 'l', source: 'spec' })
  })
  it('gives xs no correction pass, s one, m and l two', () => {
    expect(['xs', 's', 'm', 'l'].map((tier) => repairRoundsFor(tier as 'xs'))).toEqual([0, 1, 2, 2])
  })
  it('keeps only the rules that bear on tests and verification for planning-lite', () => {
    expect(planningRuleIds('REV-001 Inspect source\nTEST-001 Write the failing test first\nAPI-001 Version every route', ['REV-001', 'TEST-001', 'API-001'])).toEqual(['TEST-001'])
  })
})

async function gitRepo(dir: string): Promise<string> {
  const repo = join(dir, 'repo')
  await mkdir(join(repo, 'src'), { recursive: true })
  await mkdir(join(repo, 'tests'), { recursive: true })
  for (const [path, text] of files) await writeFile(join(repo, path), text)
  await exec('git', ['init', '-q', repo])
  await exec('git', ['-C', repo, 'add', '.'])
  await exec('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])
  return repo
}

const handoffTrace = (tier: string) => JSON.stringify({ sizeTier: { tier, computed: tier, floor: null, reasons: ['test'] }, exploration: { facts: ['save is a stub (src/items.ts:1)'], constraints: [], questions: [], uiEvidence: [], gaps: [], touches: ['src/items.ts'] } })

describe('the spec writer\'s exploration in --no-ticket layouts (NOM-79 speed)', () => {
  it.each([
    ['<dir>/spec.md beside <dir>/spec.reviewed/', 'spec.md'],
    ['<dir>/spec.reviewed/spec.reviewed.md', 'spec.reviewed/spec.reviewed.md'],
  ])('finds it for %s', async (_, specFile) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'planner-handoff-')))
    await mkdir(join(dir, 'spec.reviewed', 'trace'), { recursive: true })
    await writeFile(join(dir, 'spec.reviewed', 'trace', 'review.json'), handoffTrace('s'))
    expect((await specWriterHandoff(ticketFolderFor(join(dir, specFile)))).exploration?.touches).toEqual(['src/items.ts'])
  })
})

describe('--local on an S spec with the spec writer\'s exploration (NOM-79 speed, round 2)', () => {
  it('skips the planner\'s explorers and runs ONE combined research-plan phase on opus, exported ready with no correction pass', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'planner-s-')))
    const repo = await gitRepo(dir)
    // Two areas in the spec: without the handoff the planner would run two explorers.
    const sSpec = `${spec}\nThe change touches \`src/items.ts\` and its tests beside \`tests/example.test.ts\`.\n`
    await writeFile(join(dir, 'spec.md'), sSpec)
    await mkdir(join(dir, 'spec.reviewed', 'trace'), { recursive: true })
    await writeFile(join(dir, 'spec.reviewed', 'trace', 'review.json'), handoffTrace('s'))
    const snapshot = join(dir, 'REQUIRED.md')
    await writeSnapshot(snapshot)
    const args = { specPath: join(dir, 'spec.md'), repoPath: repo, outputDir: join(dir, 'out', 'plan.review'), guidelinesPath: snapshot }
    const first: LocalResult = await runLocal(args, { env: {} })
    if (!first.pending) throw new Error('expected a stage')
    expect(first.stage).toBe('planning')
    expect(first.tasks).toMatchObject([{ id: 'research-plan', schema: 'researchPlanSchema', model: 'opus' }])
    expect(first.tasks[0]!.agentPrompt).toContain('with the Read tool in one call (not cat')
    const prompt = await readFile(first.tasks[0]!.prompt, 'utf8')
    expect(prompt).toContain('SPEC WRITER EXPLORATION (settled evidence')
    expect(prompt).toContain('save is a stub (src/items.ts:1)')
    expect(prompt).toContain('THIS IS AN S CHANGE: ONE PHASE RESEARCHES AND PLANS')
    expect(prompt).toContain('"n/a: <every such rule ID')
    expect(prompt).toContain('with the Write tool, in one call (never a Bash heredoc')
    expect(prompt).not.toContain('EXPLORER FINDINGS (settled')
    // The evidence is in the prompt once: one source packet, one copy of the spec.
    expect(prompt.split('Source packet (budgeted)').length).toBe(2)
    // One combined answer, with the compact n/a group for the rules that do not apply.
    const research = { facts: ['save is a stub (src/items.ts:1)'], checks: [{ rule: 'n/a: REV-001', evidence: 'no rule applies to src/items.ts' }], gaps: [], decisions: [] }
    await writeFile(first.tasks[0]!.output, JSON.stringify({ research, plan: validPlan() }))
    await writeFile(first.tasks[0]!.reads!, '[]')
    const done = await runLocal(args, { env: {} })
    if (done.pending) throw new Error(`expected export, got ${done.tasks.map((task) => task.id).join(', ')}`)
    expect(done.problems).toEqual([])
    expect(done.status).toBe('ready')
    const analysis = await readFile(join(done.dir, 'run-analysis.md'), 'utf8')
    expect(analysis).toContain('| research-plan | completed |')
    expect(analysis).not.toContain('repair-1')
    // Without the handoff, the same spec explores first.
    const other = join(dir, 'alone')
    await mkdir(other)
    await writeFile(join(other, 'spec.md'), sSpec)
    const explored: LocalResult = await runLocal({ ...args, specPath: join(other, 'spec.md'), outputDir: join(dir, 'out2', 'plan.review') }, { env: {} })
    expect(explored.pending && explored.stage).toBe('explore')
  })
})

describe('compact rule checks (NOM-79 round 2)', () => {
  const guidelines = 'REV-001 Inspect\nREV-002 Paths\nTEST-001 Tests first'
  const checks = [{ rule: 'TEST-001', evidence: 'tests/items.test.ts' }, { rule: 'n/a: REV-001, REV-002', evidence: 'no rule applies to src/items.ts' }]
  it('counts an n/a group for every rule it names on XS and S', () => {
    expect(uncoveredRules(guidelines, checks, 'xs')).toEqual([])
    expect(uncoveredRules(guidelines, checks, 's')).toEqual([])
    expect(planIssues({ spec, guidelines, repo: { files, tracked: new Set(files.keys()) }, research: { facts: [], checks, gaps: [], decisions: [] }, plan: { ...validPlan(), checks: [] }, tier: 's' })).toEqual([])
  })
  it('counts it for none of them on M, L and without a tier: one reasoned check per rule, as before', () => {
    for (const tier of ['m', 'l', undefined] as const) expect(uncoveredRules(guidelines, checks, tier)).toEqual(['REV-001', 'REV-002'])
    expect(planIssues({ spec, guidelines, repo: { files, tracked: new Set(files.keys()) }, research: { facts: [], checks, gaps: [], decisions: [] }, plan: { ...validPlan(), checks: [] }, tier: 'm' })).toEqual(['Uncovered guideline: REV-001', 'Uncovered guideline: REV-002'])
    // A grouped row that does not start with n/a is read as before on every tier.
    expect(uncoveredRules(guidelines, [{ rule: 'REV-001/002' }, { rule: 'TEST-001' }], 'm')).toEqual([])
    const plan = { ...validPlan(), checks: [] }
    expect(assessPlan({ spec, guidelines, repo: { gaps: [], files, tracked: new Set(files.keys()) }, research: { facts: [], checks, gaps: [], decisions: [] }, plan, phaseErrors: [], uiRequired: false, reads: [], cancelled: false, tier: 'l' }).problems).toEqual(['Uncovered guideline: REV-001', 'Uncovered guideline: REV-002'])
  })
})

describe('--local on an XS spec (NOM-79)', () => {
  it('skips explore and research, runs one planning-lite task on sonnet, and exports a ready plan', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'planner-xs-')))
    await gitRepo(dir)
    const repo = join(dir, 'repo')
    const specPath = join(dir, 'feature', 'spec.reviewed', 'spec.reviewed.md')
    await mkdir(join(dirname(specPath), 'trace'), { recursive: true })
    await writeFile(specPath, spec)
    await writeFile(join(dirname(specPath), 'trace', 'review.json'), JSON.stringify({ sizeTier: { tier: 'xs', computed: 'xs', floor: null, reasons: ['2 files in 1 app'] }, exploration: { facts: ['save is a stub (src/items.ts:1)'], constraints: [], questions: [], uiEvidence: [], gaps: [], touches: ['src/items.ts'] } }))
    expect((await specWriterHandoff(join(dir, 'feature'))).exploration?.facts).toEqual(['save is a stub (src/items.ts:1)'])
    const snapshot = join(dir, 'REQUIRED.md')
    await writeSnapshot(snapshot)
    const args = { specPath, repoPath: repo, outputDir: join(dir, 'out', 'plan.review'), guidelinesPath: snapshot }
    const first: LocalResult = await runLocal(args, { env: {} })
    if (!first.pending) throw new Error('expected a stage')
    expect(first.stage).toBe('planning')
    expect(first.tasks).toMatchObject([{ id: 'planning-lite', schema: 'litePlanSchema', model: 'sonnet' }])
    const prompt = await readFile(first.tasks[0]!.prompt, 'utf8')
    expect(prompt).toContain('# Compact packet')
    expect(prompt).toContain('save is a stub (src/items.ts:1)')
    expect(prompt).not.toContain('REQUIRED GUIDELINES:')
    await writeFile(first.tasks[0]!.output, JSON.stringify(lite))
    const done = await runLocal(args, { env: {} })
    if (done.pending) throw new Error('expected export')
    expect(done.problems).toEqual([])
    expect(done.status).toBe('ready')
    expect(await readFile(join(done.dir, 'run-analysis.md'), 'utf8')).toContain('Size tier: **XS**')
  })
})
