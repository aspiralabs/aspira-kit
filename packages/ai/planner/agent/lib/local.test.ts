import { execFile } from 'node:child_process'
import { access, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ORIENTATION } from '@aspiralabs/ai/codebase-map'
import { DEFAULT_REQUIRED, MAX_DEPTH, MAX_PAGES } from '@aspiralabs/ai/common/lib/knowledge'
import { expect, it } from 'vitest'
import { files, spec, validPlan } from './fixtures.test-helper.ts'
import { knowledgeConfig } from './local-knowledge.ts'
import { runLocal, type LocalPending, type LocalResult } from './local.ts'
import { renderDecisionsFile } from './plan.ts'
import { planningInstructions, researchInstructions, researchSystem } from './prompts.ts'
import { SNAPSHOT_PAGES, writeSnapshot } from './snapshot.test-helper.ts'

const exec = promisify(execFile)
const PACKAGE_DIR = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const ROOT = 'https://app.notion.com/p/11111111111111111111111111111111'
const INSTRUCTIONS = 'https://app.notion.com/p/22222222222222222222222222222222'
const TOPIC_A = 'https://app.notion.com/p/33333333333333333333333333333333'
const TOPIC_B = 'https://app.notion.com/p/44444444444444444444444444444444'
const RULES = 'REV-001 Inspect source evidence'

async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'planner-local-')))
  const repo = join(dir, 'repo')
  await mkdir(join(repo, 'src'), { recursive: true })
  await mkdir(join(repo, 'tests'), { recursive: true })
  for (const [path, text] of files) await writeFile(join(repo, path), text)
  await exec('git', ['init', '-q', repo])
  await exec('git', ['-C', repo, 'add', '.'])
  await exec('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])
  const specPath = join(dir, 'feature', 'spec.reviewed', 'spec.reviewed.md')
  await mkdir(dirname(specPath), { recursive: true })
  await writeFile(specPath, spec)
  const outputDir = join(dir, 'out', 'plan.review')
  return { dir, repo, specPath, outputDir, work: `${outputDir}.local`, knowledge: `${outputDir}.local/knowledge` }
}

const header = (title: string, url: string) => `<!-- ${title} · ${url} · fetched 2026-10-05T00:00:00.000Z -->\n\n`

/** What the session writes from Notion: the index, the required pages, then the topics they route to. */
async function writeKnowledge(knowledge: string, topics = true) {
  await mkdir(knowledge, { recursive: true })
  await writeFile(join(knowledge, 'INDEX.md'), `${header('Engineering', ROOT)}<page url="${INSTRUCTIONS}">Agent Instructions</page>\n`)
  await writeFile(join(knowledge, 'REQUIRED.md'), [
    '<!-- Required reading · 2 pages · fetched 2026-10-05T00:00:00.000Z -->', '', '---', '', '# Agent Instructions', '', `<!-- ${INSTRUCTIONS} -->`, '',
    `| Any code change | <mention-page url="${TOPIC_A}"/> |`, `| API work | <page url="${TOPIC_B}">API Design</page> |`, '', '---', '', '# Review Verification', '', '<!-- https://app.notion.com/p/55555555555555555555555555555555 -->', '', RULES, '',
  ].join('\n'))
  if (!topics) return
  await writeFile(join(knowledge, 'testing-standards.md'), `${header('Testing Standards', TOPIC_A)}TEST-001 Write the failing test first.\n`)
  await writeFile(join(knowledge, 'api-design.md'), `${header('API Design', TOPIC_B)}API-001 Version every route.\n`)
}

const env = { KNOWLEDGE_PAGE: ROOT }
function pending(result: LocalResult): LocalPending {
  if (!result.pending) throw new Error(`expected a pending stage, got ${result.status}`)
  return result
}

it('ends blocked when it cannot load the knowledge, before any model stage, and refuses an incomplete folder', async () => {
  const f = await fixture()
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }
  // No KNOWLEDGE_PAGE and no NOTION_TOKEN: nothing to fetch with, so the run is blocked, never a session stage (F52).
  const none = await runLocal(args, { env: {} })
  expect(none).toMatchObject({ pending: false, status: 'blocked', stage: 'knowledge' })
  expect(none.pending === false && none.status === 'blocked' ? none.reason : '').toMatch(/NOTION_TOKEN[\s\S]*KNOWLEDGE_PAGE/)
  const first = await runLocal(args, { env })
  expect(first).toMatchObject({ pending: false, status: 'blocked', stage: 'knowledge' })
  expect(JSON.stringify(first)).toContain(join(f.repo, '.env.local'))
  expect(JSON.stringify(first)).not.toMatch(/Notion MCP/i)
  await expect(readdir(join(f.work, 'outputs'))).rejects.toThrow()
  expect(await runLocal({ ...args, finish: true }, { env })).toMatchObject({ pending: false, status: 'blocked' })
  // A truncated required page is not knowledge either.
  await writeKnowledge(f.knowledge)
  await writeFile(join(f.knowledge, 'REQUIRED.md'), `${await readFile(join(f.knowledge, 'REQUIRED.md'), 'utf8')}\nTRUNCATED by the Notion API\n`)
  await expect(runLocal(args, { env })).rejects.toThrow('REQUIRED.md')
  await expect(readdir(join(f.work, 'outputs'))).rejects.toThrow()
})

it('reads the pages the agent\'s own knowledge configuration loads: index, required, then the topics they route to', async () => {
  expect(knowledgeConfig(env)).toEqual({ page: ROOT, required: DEFAULT_REQUIRED, maxDepth: MAX_DEPTH, maxPages: MAX_PAGES })
  expect(knowledgeConfig({ ...env, KNOWLEDGE_REQUIRED: 'Alpha, Beta' }).required).toEqual(['Alpha', 'Beta'])
  // A folder whose required pages are missing is incomplete; a topic page the walk never reached is not (F47).
  const missing = await fixture()
  await writeKnowledge(missing.knowledge)
  await expect(runLocal({ specPath: missing.specPath, repoPath: missing.repo, outputDir: missing.outputDir }, { env: { ...env, KNOWLEDGE_REQUIRED: 'Alpha, Beta' } })).rejects.toThrow('Alpha')
  const noTopics = await fixture()
  await writeKnowledge(noTopics.knowledge, false)
  const research = pending(await runLocal({ specPath: noTopics.specPath, repoPath: noTopics.repo, outputDir: noTopics.outputDir }, { env }))
  expect(research.stage).toBe('research')
  expect(await readFile(research.tasks[0]!.prompt, 'utf8')).not.toContain('testing-standards.md')
  const f = await fixture()
  await writeKnowledge(f.knowledge)
  const withTopics = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env }))
  expect(withTopics.stage).toBe('research')
  const prompt = await readFile(withTopics.tasks[0]!.prompt, 'utf8')
  expect(prompt).toContain(join(f.knowledge, 'testing-standards.md'))
  expect(prompt).toContain(join(f.knowledge, 'api-design.md'))
})

it('writes prompt files from the live agent files, so editing the agent changes them', async () => {
  const f = await fixture()
  await writeKnowledge(f.knowledge)
  const research = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env }))
  expect(research.stage).toBe('research')
  const prompt = await readFile(research.tasks[0]!.prompt, 'utf8')
  expect(prompt).toContain(`## System\n\n${researchSystem}\n`)
  // NOM-79 speed: the required rules' text, excerpted, and the file named.
  expect(prompt).toContain(`REQUIRED GUIDELINES (excerpts: the text of the 1 of 1 required rules this phase checks; the full file is ${join(f.knowledge, 'REQUIRED.md')}`)
  expect(prompt).toContain('REV-001')
  expect(prompt).toContain(`\n\n${researchInstructions}\n`)
  expect(prompt).toContain(join(f.knowledge, 'api-design.md'))
  const router = await readFile(research.router, 'utf8')
  expect(router).toContain(await readFile(join(PACKAGE_DIR, 'agent/instructions.md'), 'utf8'))

  // A copy of the agent with edited instruction files: the next prompt files follow the edit.
  const edited = join(f.dir, 'agent-copy')
  await cp(join(PACKAGE_DIR, 'agent'), join(edited, 'agent'), { recursive: true })
  await writeFile(join(edited, 'agent/lib/prompts.ts'), (await readFile(join(PACKAGE_DIR, 'agent/lib/prompts.ts'), 'utf8')).replace('Finish with submit_research.', 'Finish with submit_research. EDITED RESEARCH RULE.'))
  await writeFile(join(edited, 'agent/instructions.md'), 'EDITED ROUTER RULE.\n')
  const again = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env, packageDir: edited }))
  expect(await readFile(again.tasks[0]!.prompt, 'utf8')).toContain('EDITED RESEARCH RULE.')
  expect(await readFile(again.router, 'utf8')).toContain('EDITED ROUTER RULE.')
  expect(await readFile(again.router, 'utf8')).not.toContain('You route planner requests.')
})

it('validates outputs against the agent schemas, refuses a mid-run knowledge change, and exports like the agent', async () => {
  const f = await fixture()
  await writeKnowledge(f.knowledge)
  const research = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env }))
  const task = research.tasks[0]!
  await writeFile(task.output, JSON.stringify({ facts: 'not a list' }))
  const retry = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env }))
  expect(retry.tasks[0]).toMatchObject({ id: 'research', retry: true })
  expect(retry.tasks[0]!.error).toBeTruthy()
  expect(await readdir(join(f.work, 'outputs'))).toContain('research.rejected-1.json')

  const evidence = { facts: ['src/items.ts:1 establishes save'], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }
  await writeFile(task.output, JSON.stringify(evidence))
  const planning = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env }))
  expect(planning.stage).toBe('planning')
  const planPrompt = await readFile(planning.tasks[0]!.prompt, 'utf8')
  // NOM-79 speed: the topic pages by name, not in full.
  expect(planPrompt).toContain(`\n\nRESEARCH:\n${JSON.stringify(evidence)}\n\nGUIDELINE PAGES READ DURING RESEARCH (by name;`)
  expect(planPrompt).toContain(`\n- ${join(f.knowledge, 'testing-standards.md')}\n`)
  expect(planPrompt).not.toContain('TEST-001 Write the failing test first.')
  expect(planPrompt).toContain(`\n\n${planningInstructions}\n`)

  const original = await readFile(join(f.knowledge, 'api-design.md'), 'utf8')
  await writeFile(join(f.knowledge, 'api-design.md'), `${original}API-002 Added mid-run.\n`)
  await expect(runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env })).rejects.toThrow('knowledge changed')
  await writeFile(join(f.knowledge, 'api-design.md'), original)

  await writeFile(planning.tasks[0]!.output, JSON.stringify(validPlan()))
  const done = await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir }, { env })
  if (done.pending) throw new Error('expected export')
  expect(done.status).toBe('ready')
  expect((await readdir(f.outputDir)).sort()).toEqual(['plan.reviewed.md', 'run-analysis.md', 'trace'])
  const knowledge = JSON.parse(await readFile(join(f.outputDir, 'trace/knowledge.json'), 'utf8')) as { source: string; pages: { url: string }[] }
  expect(knowledge.source).toBe('notion')
  expect(knowledge.pages.map((page) => page.url)).toEqual(expect.arrayContaining([ROOT, INSTRUCTIONS, TOPIC_A, TOPIC_B]))
  expect(await readFile(join(f.outputDir, 'trace/knowledge/api-design.md'), 'utf8')).toBe(original)
  const review = JSON.parse(await readFile(join(f.outputDir, 'trace/review.json'), 'utf8')) as { mode: string; status: string }
  expect(review).toMatchObject({ mode: 'local', status: 'ready' })
  await expect(access(f.work)).rejects.toThrow()
})

it('takes a --guidelines snapshot instead of Notion, and --finish exports a missing stage as incomplete', async () => {
  const f = await fixture()
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  const research = pending(await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }, { env: {} }))
  expect(research.stage).toBe('research')
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }))
  const done = await runLocal({ specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot, finish: true }, { env: {} })
  if (done.pending) throw new Error('expected export')
  expect(done.status).toBe('incomplete')
  expect(done.problems).toContain('planning: no output was produced in the session')
  expect(done.problems).toContain('No structured plan produced')
  expect(JSON.parse(await readFile(join(f.outputDir, 'trace/knowledge.json'), 'utf8'))).toMatchObject({ source: 'snapshot', snapshot })
})

it('refuses research that leaves a required rule out, and runs the agent\'s correction pass on a failing plan', async () => {
  const f = await fixture()
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }
  const research = pending(await runLocal(args, { env: {} }))
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: [], checks: [], gaps: [], decisions: [] }))
  const refused = pending(await runLocal(args, { env: {} }))
  expect(refused.tasks[0]).toMatchObject({ id: 'research', retry: true, error: expect.stringContaining('REV-001') })
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }))
  const planning = pending(await runLocal(args, { env: {} }))
  const broken = validPlan(); broken.tasks[1]!.dependsOn = []
  await writeFile(planning.tasks[0]!.output, JSON.stringify(broken))
  const repair = pending(await runLocal(args, { env: {} }))
  expect(repair).toMatchObject({ stage: 'planning', tasks: [{ id: 'repair-1', schema: 'planPatchSchema' }] })
  expect(await readFile(repair.tasks[0]!.prompt, 'utf8')).toContain('PLAN CHECKS:\n- Implementation P2 needs an earlier test dependency for F1')
  // The correction pass answers with only the task it fixes; the rest of the plan stays as planning wrote it.
  await writeFile(repair.tasks[0]!.output, JSON.stringify({ tasks: [validPlan().tasks[1]] }))
  const done = await runLocal(args, { env: {} })
  if (done.pending) throw new Error('expected export')
  expect(done.status).toBe('ready')
  expect(JSON.parse(await readFile(join(done.dir, 'trace', 'plan.json'), 'utf8')).tasks.map((task: { id: string; dependsOn: string[] }) => [task.id, task.dependsOn])).toEqual([['P1', []], ['P2', ['P1']], ['P3', ['P2']]])
})

it('accepts research\'s second miss and asks once for only the rules still uncovered after planning (KIT-81)', async () => {
  for (const answers of [true, false]) {
    const f = await fixture()
    const snapshot = join(f.dir, 'REQUIRED.md')
    await writeSnapshot(snapshot, [...SNAPSHOT_PAGES, { id: '33333333-3333-3333-3333-333333333333', title: 'API Rules', url: 'https://www.notion.so/API-Rules-33333333333333333333333333333333', markdown: 'REV-002 Version every route' }])
    const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }
    const research = pending(await runLocal(args, { env: {} }))
    const partial = JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] })
    await writeFile(research.tasks[0]!.output, partial)
    const refused = pending(await runLocal(args, { env: {} }))
    expect(refused.tasks[0]).toMatchObject({ id: 'research', retry: true, error: expect.stringContaining('REV-002') })
    await writeFile(research.tasks[0]!.output, partial)
    const planning = pending(await runLocal(args, { env: {} }))
    expect(planning.tasks[0]!.id).toBe('planning')
    await writeFile(planning.tasks[0]!.output, JSON.stringify(validPlan()))
    // The correction pass does not add the check, so the rule is still uncovered after it.
    const repair = pending(await runLocal(args, { env: {} }))
    await writeFile(repair.tasks[0]!.output, JSON.stringify({}))
    const asked = pending(await runLocal(args, { env: {} }))
    expect(asked).toMatchObject({ stage: 'planning', tasks: [{ id: 'rule-checks', schema: 'ruleChecksSchema', model: 'sonnet' }] })
    const prompt = await readFile(asked.tasks[0]!.prompt, 'utf8')
    expect(prompt).toContain('no check for these required rules: REV-002.')
    expect(prompt).toContain('A rule that does not apply still needs its own check.')
    await writeFile(asked.tasks[0]!.output, JSON.stringify({ checks: answers ? [{ rule: 'REV-002', evidence: 'Not applicable: the plan adds no route.' }] : [] }))
    const done = await runLocal(args, { env: {} })
    if (done.pending) throw new Error('expected export')
    expect({ status: done.status, problems: done.problems }).toEqual(answers ? { status: 'ready', problems: [] } : { status: 'incomplete', problems: ['Uncovered guideline: REV-002'] })
  }
})

it('sends back a correction patch that does not merge into the plan, naming why', async () => {
  const f = await fixture()
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }
  const research = pending(await runLocal(args, { env: {} }))
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }))
  const planning = pending(await runLocal(args, { env: {} }))
  const broken = validPlan(); broken.tasks[1]!.dependsOn = []
  await writeFile(planning.tasks[0]!.output, JSON.stringify(broken))
  const repair = pending(await runLocal(args, { env: {} }))
  await writeFile(repair.tasks[0]!.output, JSON.stringify({ removeTaskIds: ['P1', 'P2', 'P3'] }))
  const again = pending(await runLocal(args, { env: {} }))
  expect(again.tasks[0]).toMatchObject({ id: 'repair-1', retry: true, error: expect.stringContaining('does not merge into the previous plan') })
})

it('reads the option the author ticked in trace/decisions.md on the rerun and records it as theirs', async () => {
  const f = await fixture()
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }
  const retention = { question: 'Keep saved items forever?', options: ['Keep forever', 'Expire after 30 days'], recommended: 'Keep forever', reasoning: 'nothing else expires', whyYours: 'storage cost' }
  const research = pending(await runLocal(args, { env: {} }))
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [retention] }))
  const planning = pending(await runLocal(args, { env: {} }))
  await writeFile(planning.tasks[0]!.output, JSON.stringify(validPlan()))
  const first = await runLocal(args, { env: {} })
  if (first.pending) throw new Error('expected export')
  expect(first.status).toBe('needs-author')
  expect(first.decisions).toEqual([{ ...retention, id: 'D1', decidedBy: 'open', answer: null }])
  const decisionsFile = join(f.outputDir, 'trace/decisions.md')
  expect(await readFile(decisionsFile, 'utf8')).toBe(renderDecisionsFile('needs-author', first.decisions))

  await writeFile(decisionsFile, (await readFile(decisionsFile, 'utf8')).replace('- [ ] Expire after 30 days', '- [x] Expire after 30 days'))
  const again = pending(await runLocal(args, { env: {} }))
  // KIT-89: research and planning get the author's answer as settled input, not only the export.
  const settled = '- D1 — Keep saved items forever?\n  The author\'s answer: Expire after 30 days'
  expect(await readFile(again.tasks[0]!.prompt, 'utf8')).toContain(settled)
  await writeFile(again.tasks[0]!.output, JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [retention] }))
  const replanning = pending(await runLocal(args, { env: {} }))
  expect(await readFile(replanning.tasks[0]!.prompt, 'utf8')).toContain(settled)
  await writeFile(replanning.tasks[0]!.output, JSON.stringify(validPlan()))
  const second = await runLocal(args, { env: {} })
  if (second.pending) throw new Error('expected export')
  expect(second.status).toBe('ready')
  expect(second.decisions).toEqual([{ ...retention, id: 'D1', decidedBy: 'author', answer: 'Expire after 30 days' }])
  const review = JSON.parse(await readFile(join(f.outputDir, 'trace/review.json'), 'utf8')) as { status: string; decisions: { decidedBy: string }[] }
  expect(review.status).toBe('ready')
  expect(review.decisions.filter((d) => d.decidedBy === 'open')).toEqual([])
})

it('runs one explorer per area in parallel before research, folds their touches in, and gives planning only the packet index', async () => {
  const f = await fixture()
  await writeFile(f.specPath, `${spec}\nThe change touches \`src/items.ts\` and its tests beside \`tests/example.test.ts\`.\n`)
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }
  const explore = pending(await runLocal(args, { env: {} }))
  expect(explore).toMatchObject({ stage: 'explore', tasks: [{ id: 'explore-1', model: 'haiku', schema: 'exploreSchema' }, { id: 'explore-2', model: 'haiku', schema: 'exploreSchema' }] })
  const touch = { path: 'src/items.ts', operation: 'modify', symbols: ['save'], lines: '1-1', why: 'persist the item' }
  await writeFile(explore.tasks[0]!.output, JSON.stringify({ facts: ['save is the only export (src/items.ts:1)'], touches: [touch], gaps: [] }))
  await writeFile(explore.tasks[1]!.output, JSON.stringify({ facts: ['tests use vitest (tests/example.test.ts:1)'], touches: [], gaps: [] }))
  const research = pending(await runLocal(args, { env: {} }))
  expect(research.stage).toBe('research')
  expect(await readFile(research.tasks[0]!.prompt, 'utf8')).toContain('EXPLORER FINDINGS')
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }))
  const planning = pending(await runLocal(args, { env: {} }))
  const prompt = await readFile(planning.tasks[0]!.prompt, 'utf8')
  expect({ index: prompt.includes("SOURCE ALREADY IN RESEARCH'S PACKET"), packet: prompt.includes('SOURCE src/items.ts ('), touch: prompt.includes('"path":"src/items.ts","operation":"modify"'), fact: prompt.includes('save is the only export') }).toEqual({ index: true, packet: false, touch: true, fact: true })
  // The plan cites the target by symbol: no line number needed.
  const plan = validPlan(); plan.tasks[1]!.changes[0]!.evidence = ['src/items.ts#save']
  await writeFile(planning.tasks[0]!.output, JSON.stringify(plan))
  const done = await runLocal(args, { env: {} })
  if (done.pending) throw new Error('expected export')
  expect(done.status).toBe('ready')
})

const SLOW = 180_000

/** A fixture whose reviewed spec names src/lib.ts, a tracked file that src/items.ts imports; the map folder stays out of the diff. */
async function mapFixture() {
  const f = await fixture()
  await writeFile(join(f.repo, 'src/lib.ts'), 'export const shared = 1\n')
  await writeFile(join(f.repo, 'src/items.ts'), "import { shared } from './lib.ts'\nexport function save() { return shared }\n")
  await writeFile(join(f.repo, '.git', 'info', 'exclude'), '.codebase-map/\n')
  await exec('git', ['-C', f.repo, 'add', '.'])
  await exec('git', ['-C', f.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'lib'])
  await writeFile(f.specPath, `${spec}\nThe change touches \`src/lib.ts\`.\n`)
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  const packetPath = join(f.dir, 'packet.md')
  await writeFile(packetPath, 'PACKET BODY\n')
  return { ...f, snapshot, packetPath, aspira: join(f.dir, 'aspira.json') }
}

const evidence = { facts: [], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }

it('T17: with useCodebaseMap false or absent the research and planning prompts are the unchanged ones', async () => {
  const f = await mapFixture()
  const second = join(f.dir, 'out2', 'plan.review')
  const prompts = async (outputDir: string, work: string) => {
    const args = { specPath: f.specPath, repoPath: f.repo, outputDir, guidelinesPath: f.snapshot, packetPath: f.packetPath }
    const research = pending(await runLocal(args, { env: {} }))
    const researchPrompt = await readFile(research.tasks[0]!.prompt, 'utf8')
    await writeFile(research.tasks[0]!.output, JSON.stringify(evidence))
    const planning = pending(await runLocal(args, { env: {} }))
    const planningPrompt = await readFile(planning.tasks[0]!.prompt, 'utf8')
    return [researchPrompt, planningPrompt].map((text) => text.split(work).join('WORK'))
  }
  const absent = await prompts(f.outputDir, f.work)
  await writeFile(f.aspira, JSON.stringify({ useCodebaseMap: false }))
  const off = await prompts(second, `${second}.local`)
  expect(off).toEqual(absent)
  for (const text of off) {
    expect(text).not.toContain(ORIENTATION)
    expect(text).not.toContain('Codebase brief')
  }
  await expect(access(join(f.repo, '.codebase-map'))).rejects.toThrow()
}, SLOW)

it('NOVA1.1: with useCodebaseMap false or absent run-analysis.md says the map was not used, opt-in off', async () => {
  for (const key of [false, undefined] as const) {
    const f = await mapFixture()
    if (key !== undefined) await writeFile(f.aspira, JSON.stringify({ useCodebaseMap: key }))
    const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: f.snapshot, packetPath: f.packetPath }
    const research = pending(await runLocal(args, { env: {} }))
    await writeFile(research.tasks[0]!.output, JSON.stringify(evidence))
    const planning = pending(await runLocal(args, { env: {} }))
    await writeFile(planning.tasks[0]!.output, JSON.stringify(validPlan()))
    const done = await runLocal(args, { env: {} })
    if (done.pending) throw new Error('expected export')
    expect(await readFile(join(done.dir, 'run-analysis.md'), 'utf8')).toContain('Codebase map: not used (opt-in off)')
  }
}, SLOW)

it('T18: with useCodebaseMap on, research and planning carry the brief after the run packet, saved once and reused, and run-analysis.md names the map', async () => {
  const f = await mapFixture()
  await writeFile(f.aspira, JSON.stringify({ useCodebaseMap: true }))
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: f.snapshot, packetPath: f.packetPath }
  const research = pending(await runLocal(args, { env: {} }))
  const researchPrompt = await readFile(research.tasks[0]!.prompt, 'utf8')
  const start = researchPrompt.indexOf('Codebase brief')
  expect(start).toBeGreaterThan(researchPrompt.indexOf('RUN PACKET'))
  const brief = researchPrompt.slice(start)
  expect(brief).toContain(ORIENTATION)
  expect(brief).toMatch(/Impact[^\n]*\n\s+src\/items\.ts/)
  // Saved once: with the map gone, the next call still carries the same brief.
  await rm(join(f.repo, '.codebase-map'), { recursive: true, force: true })
  await writeFile(research.tasks[0]!.output, JSON.stringify(evidence))
  const planning = pending(await runLocal(args, { env: {} }))
  const planningPrompt = await readFile(planning.tasks[0]!.prompt, 'utf8')
  const briefLine = brief.split('\n').slice(0, 2).join('\n')
  expect(planningPrompt.indexOf(briefLine)).toBeGreaterThan(planningPrompt.indexOf('RUN PACKET'))
  expect(planningPrompt).toMatch(/impact files/i)
  await writeFile(planning.tasks[0]!.output, JSON.stringify(validPlan()))
  const saved = JSON.parse(await readFile(join(f.work, 'codebase-map-brief.json'), 'utf8')) as { report: string }
  const done = await runLocal(args, { env: {} })
  if (done.pending) throw new Error('expected export')
  const analysis = await readFile(join(done.dir, 'run-analysis.md'), 'utf8')
  expect(analysis).toMatch(/Codebase map: used/)
  // NOVA1.1: the line is the helper's report verbatim, the same words every agent prints.
  expect(analysis.split('\n')).toContain(saved.report)
}, SLOW)

// KIT-96: NOM-11's ticket had a Plan page that was only the board's placeholder and no review record. The pull
// put it in plan.review/plan.reviewed.md, and both planner runs ended with no trace/review.json after the whole
// run: the export refused the directory. A placeholder is replaced; a Plan page with real content is still kept.
async function plannedOver(existing: string) {
  const f = await fixture()
  const snapshot = join(f.dir, 'REQUIRED.md')
  await writeSnapshot(snapshot)
  await mkdir(f.outputDir, { recursive: true })
  await writeFile(join(f.outputDir, 'plan.reviewed.md'), existing)
  const args = { specPath: f.specPath, repoPath: f.repo, outputDir: f.outputDir, guidelinesPath: snapshot }
  const research = pending(await runLocal(args, { env: {} }))
  await writeFile(research.tasks[0]!.output, JSON.stringify({ facts: ['src/items.ts:1 establishes save'], checks: [{ rule: 'REV-001', evidence: 'src/items.ts:1' }], gaps: [], decisions: [] }))
  const planning = pending(await runLocal(args, { env: {} }))
  await writeFile(planning.tasks[0]!.output, JSON.stringify(validPlan()))
  return { f, done: () => runLocal(args, { env: {} }) }
}

it('KIT-96: writes over a pulled Plan page that is only the empty placeholder and has no review record, and reaches a ready plan', async () => {
  const placeholder = 'No plan yet. The implementation plan (tasks plus unit and integration test checklists) goes here once the spec is approved.\n'
  const { f, done } = await plannedOver(placeholder)
  const result = await done()
  if (result.pending) throw new Error('expected export')
  expect(result.status).toBe('ready')
  expect(await readFile(join(f.outputDir, 'plan.reviewed.md'), 'utf8')).not.toContain('No plan yet')
  expect(JSON.parse(await readFile(join(f.outputDir, 'trace/review.json'), 'utf8'))).toMatchObject({ status: 'ready' })
})

it('KIT-96: still refuses to replace a pulled Plan page with real content and no review record', async () => {
  const real = '# Plan\n\n- P1: Add the export script by hand.\n'
  const { f, done } = await plannedOver(real)
  await expect(done()).rejects.toThrow('Refusing to replace a directory without trace/review.json')
  expect(await readFile(join(f.outputDir, 'plan.reviewed.md'), 'utf8')).toBe(real)
})
