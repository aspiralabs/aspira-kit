// SCOOP-66 dry run: what a --local implementor run costs the orchestrator, before and after the speed fixes, with
// no model call and no network. For a SCOOP-66-shaped build (13 tasks: wave 1 four worker lanes, then a chain of
// four single-lane waves, then the verification task) and an S-size one, it drives runLocal from the first stage to
// the final verification on a temp repository, writing what the session would, and measures the prompt files it
// writes. "Before" is the real code of the commit before the fixes (its agent/lib and agent files, read from git
// and run as they were), driven the same way; nothing is hardcoded. Suite-wide command executions are counted from
// the plan with the old procedure's rule (each task runs its own commands, the orchestrator re-runs every task
// command of the wave, then the verification task's commands at the end) against the new budget.
// Run: node --import amaro/strip --experimental-strip-types scripts/implementor-dryrun.ts [--before <git ref>]

import { execFile } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { projectGateChecks, runLocal } from '../agent/lib/local.ts'
import { drive, makeRepo, SCOOP66, SMALL, type AnyRunLocal, type Fixture, type SeenStage } from '../agent/lib/run-fixture.test-helper.ts'
import { classifyCommand, finalChecks, taskBudget, waveBudget } from '../agent/lib/verify-budget.ts'

const exec = promisify(execFile)
const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)))
/** The repository root (git paths below are relative to it). */
const KIT = (await exec('git', ['-C', PACKAGE, 'rev-parse', '--show-toplevel'])).stdout.trim()
const MARKER = 'packages/ai/implementor/agent/lib/verify-budget.ts'

/**
 * The commit before the speed fixes: the parent of the commit that added verify-budget.ts, or HEAD while it is
 * uncommitted. A shallow clone (CI) that lacks that parent falls back to HEAD, said so in the output.
 */
async function beforeRef(given: string | undefined): Promise<{ ref: string; note: string }> {
  if (given !== undefined) return { ref: given, note: '' }
  const added = (await exec('git', ['-C', KIT, 'log', '--diff-filter=A', '--format=%H', '--', MARKER])).stdout.trim().split('\n').filter(Boolean).at(-1)
  if (added === undefined) return { ref: 'HEAD', note: '' }
  const present = await exec('git', ['-C', KIT, 'cat-file', '-e', `${added}^`]).then(() => true, () => false)
  return present ? { ref: `${added}^`, note: '' } : { ref: 'HEAD', note: ` (the commit before ${added.slice(0, 7)} is not in this clone, so "before" is HEAD: deepen the clone for a real comparison)` }
}

/** The old runLocal: its agent/lib sources and agent files at `ref`, written beside this package so its imports resolve as they did. */
async function loadBefore(ref: string): Promise<{ run: AnyRunLocal; packageDir: string; cleanup: () => Promise<void> }> {
  const dir = join(PACKAGE, `.dryrun-before-${process.pid}`)
  await rm(dir, { recursive: true, force: true })
  const show = async (path: string) => (await exec('git', ['-C', KIT, 'show', `${ref}:packages/ai/implementor/${path}`], { maxBuffer: 16 * 1024 * 1024 })).stdout
  const listed = (await exec('git', ['-C', KIT, 'ls-tree', '--name-only', `${ref}`, 'packages/ai/implementor/agent/lib/'])).stdout.split('\n').filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.includes('test-helper'))
  for (const path of [...listed.map((file) => file.replace('packages/ai/implementor/', '')), 'agent/skills/aspira-implementor/SKILL.md', 'agent/instructions.md']) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), await show(path))
  }
  const cleanup = () => rm(dir, { recursive: true, force: true })
  try {
    const module = (await import(pathToFileURL(join(dir, 'agent/lib/local.ts')).href)) as { runLocal: AnyRunLocal }
    return { run: module.runLocal, packageDir: dir, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}

type Measured = { stages: SeenStage[]; orchestrator: number; worker: number; perStage: { id: string; bytes: number; waves: number[] }[] }
const measure = (stages: SeenStage[]): Measured => {
  const prompts = stages.flatMap((stage) => stage.prompts)
  const sum = (agent: string) => prompts.filter((p) => p.agent === agent).reduce((total, p) => total + Buffer.byteLength(p.text), 0)
  return { stages, orchestrator: sum('orchestrator'), worker: sum('worker'), perStage: stages.flatMap((stage) => stage.prompts.filter((p) => p.agent === 'orchestrator').map((p) => ({ id: p.id, bytes: Buffer.byteLength(p.text), waves: stage.waves }))) }
}

/** Suite-wide executions and targeted commands of one plan, by the old rule and by the budget (standalone, and in a build-feature step). */
async function executions(fixture: Fixture, repo: string) {
  const tasks = new Map(fixture.plan.tasks.map((t) => [t.id, t]))
  const suite = (command: string) => classifyCommand(command).scope === 'suite'
  const key = (command: string) => classifyCommand(command).key
  let before = 0
  let beforeTargeted = 0
  for (const wave of fixture.parallelization.waves) {
    const ids = wave.lanes.flatMap((l) => l.tasks)
    const commands = ids.flatMap((id) => tasks.get(id)!.commands)
    before += commands.filter(suite).length + new Set(commands.filter(suite).map(key)).size
    beforeTargeted += new Set(commands.filter((c) => !suite(c)).map(key)).size
  }
  const verification = fixture.plan.tasks.filter((t) => t.kind === 'verification').flatMap((t) => t.commands)
  before += new Set(verification.filter(suite).map(key)).size
  const scripts = (dir: string, script: string) => {
    const pkg = fixture.files[dir === '.' ? 'package.json' : `${dir}/package.json`]
    return pkg === undefined ? null : ((JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts?.[script] ?? null)
  }
  const budgets = new Map(fixture.plan.tasks.map((t) => [t.id, taskBudget(t, fixture.plan.tests, scripts)]))
  const kinds = new Map(fixture.plan.tasks.map((t) => [t.id, t.kind]))
  let inWaves = 0
  let targeted = 0
  for (const wave of fixture.parallelization.waves) {
    const ids = wave.lanes.flatMap((l) => l.tasks)
    const kept = ids.flatMap((id) => budgets.get(id)!.wave.filter((w) => w.kept === true))
    const budget = waveBudget(ids.map((id) => budgets.get(id)!), kinds)
    inWaves += kept.length + budget.commands.filter((c) => c.kept === true).length
    targeted += budget.commands.filter((c) => c.kept !== true).length
  }
  const deferred = fixture.plan.tasks.flatMap((t) => budgets.get(t.id)!.deferred.map((classified) => ({ classified, task: t.id })))
  const gate = await projectGateChecks(repo)
  const finalSuite = (parentRun: boolean) => finalChecks(deferred, { gate, parentRun, logDir: '/v' }).filter((c) => c.action === 'run' && suite(c.command)).length
  const ciOnly = finalChecks(deferred, { gate, parentRun: false, logDir: '/v' }).filter((c) => c.action === 'ci-only').length
  const gated = finalChecks(deferred, { gate, parentRun: true, logDir: '/v' }).filter((c) => c.action === 'project-gate').length
  return { before, beforeTargeted, after: inWaves + finalSuite(false), afterGate: inWaves + finalSuite(true), inWaves, targeted, ciOnly, gated }
}

const k = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`
const tok = (bytes: number) => `~${Math.round(bytes / 4 / 100) / 10}k tok`
const pad = (text: string | number, width: number) => String(text).padEnd(width)
const cols = (...cells: (string | number)[]) => [pad(cells[0]!, 26), pad(cells[1]!, 26), String(cells[2]!)].join('')
const spanOf = (waves: number[]) => (waves.length > 1 ? ` (waves ${waves[0]}-${waves.at(-1)})` : '')

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { before: { type: 'string' } } })
  const { ref, note } = await beforeRef(values.before)
  const old = await loadBefore(ref)
  const lines: string[] = []
  const out = (line = '') => lines.push(line)
  try {
    out(`Implementor --local dry run (SCOOP-66 speed): before = ${ref} (its own runLocal and agent files, from git)${note}; after = this checkout. No model call.`)
    for (const fixture of [SCOOP66, SMALL]) {
      const runs: Measured[] = []
      for (const [run, packageDir] of [[old.run, old.packageDir], [runLocal as unknown as AnyRunLocal, PACKAGE]] as const) {
        const made = await makeRepo(fixture)
        try {
          runs.push(measure(await drive(run, fixture, made, { packageDir })))
        } finally {
          await made.cleanup()
        }
      }
      const [before, after] = runs as [Measured, Measured]
      const made = await makeRepo(fixture)
      const counts = await executions(fixture, made.repo).finally(() => made.cleanup())
      const waves = fixture.parallelization.waves
      out()
      out(`## ${fixture.name}: ${fixture.plan.tasks.length} tasks in ${waves.length} waves (${waves.filter((w) => w.lanes.length > 1).length} parallel, max ${Math.max(...waves.map((w) => w.lanes.length))} lanes; ${waves.filter((w) => w.lanes.every((l) => !l.worker)).length} orchestrator-only)`)
      out()
      out(cols('orchestrator stage', 'before', 'after'))
      const ids = [...new Set([...before.perStage.map((s) => s.id), ...after.perStage.map((s) => s.id)])]
      for (const id of ids) {
        const b = before.perStage.find((s) => s.id === id)
        const a = after.perStage.find((s) => s.id === id)
        out(cols(id, b === undefined ? '-' : `${k(b.bytes)} ${tok(b.bytes)}`, a === undefined ? (b === undefined ? '-' : '(in the chain stage)') : `${k(a.bytes)} ${tok(a.bytes)}${spanOf(a.waves)}`))
      }
      const row = (label: string, b: string | number, a: string | number) => out(cols(label, b, a))
      row('orchestrator total', `${k(before.orchestrator)} ${tok(before.orchestrator)}`, `${k(after.orchestrator)} ${tok(after.orchestrator)}`)
      row('worker prompts total', `${k(before.worker)} ${tok(before.worker)}`, `${k(after.worker)} ${tok(after.worker)}`)
      row('local round trips', before.stages.length, after.stages.length)
      row('suite-wide runs', `${counts.before} (per wave + end)`, `${counts.after} (${counts.inWaves} in waves + end)`)
      row('  as a build-feature step', counts.before, `${counts.afterGate} (${counts.gated} left to the gate)`)
      row('  ciOnly not run', 0, counts.ciOnly)
      row('targeted wave cmds', counts.beforeTargeted, counts.targeted)
      out(`saved: orchestrator prompts ${Math.round((1 - after.orchestrator / before.orchestrator) * 100)}%, suite-wide runs ${counts.before - counts.after} standalone / ${counts.before - counts.afterGate} as a build-feature step.`)
    }
  } finally {
    await old.cleanup()
  }
  console.log(lines.join('\n'))
}

await main()
