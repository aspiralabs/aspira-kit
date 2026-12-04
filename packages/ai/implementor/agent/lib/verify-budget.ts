// The verification budget (SCOOP-66 speed): which of a plan task's commands run in its wave and which run
// once, at the final verification. SCOOP-66 spent about 20 of its 45 minutes re-running the Docker-backed
// integration suite and the full unit suite inside waves, because the procedure said "re-run every task
// command from the wave" and the plan's commands included suite-wide ones. Pure: no file or process access
// beyond the `scriptBody` seam the caller passes. A command is suite-wide only when it is recognised as one
// (the whole unit suite, an integration or e2e suite, a full build, a repo-wide check, lint or typecheck);
// anything unrecognised stays targeted, so a wave never loses a check it used to run.

import { posix } from 'node:path'

/** What a command checks. `other` is a command that is not a check this module knows (a codegen, a migration). */
export type CheckKind = 'unit' | 'integration' | 'e2e' | 'typecheck' | 'lint' | 'build' | 'check' | 'other'

/** A command, read: where it runs, what it runs, and whether it is targeted or suite-wide. */
export type ClassifiedCommand = {
  /** The command as the plan wrote it. */
  command: string
  /** The directory it runs in, relative to the repository ('.' for the root): a leading `cd <dir> &&`, or `pnpm -C <dir>`. */
  dir: string
  /** The command without the directory change, whitespace collapsed and `pnpm run x` read as `pnpm x`. */
  body: string
  /** dir and body: two commands with the same key run the same check. */
  key: string
  scope: 'targeted' | 'suite'
  kind: CheckKind
  /** One phrase saying why, for the stage input. */
  reason: string
}

const SHELL_OPERATORS = /[;|<>`$]|&&|\|\|/
const MANAGERS = new Set(['pnpm', 'yarn', 'bun'])
const RUNNERS_X = new Set(['npx', 'pnpx', 'bunx'])
const TEST_RUNNERS = new Set(['vitest', 'jest', 'mocha', 'ava', 'pytest', 'rspec', 'tap', 'playwright', 'cypress'])
const KNOWN_TOOLS = new Set([...TEST_RUNNERS, 'tsc', 'vue-tsc', 'eslint', 'biome', 'prettier', 'next', 'vite', 'go', 'cargo', 'ruff', 'mypy', 'turbo', 'nx'])
/** Flags that take the next word as their value, so it is not read as a file. */
const VALUE_FLAGS = new Set(['-c', '--config', '--project', '--reporter', '--reporters', '--root', '-r', '--dir', '--environment', '--pool', '--shard', '--mode', '--outputFile', '--maxWorkers', '--minWorkers', '--testTimeout', '--workspace', '-p', '--tsconfig', '--format', '-f', '--ext', '--max-warnings', '--cache-location', '--rootDir', '--selectProjects', '--browser', '--retries', '--workers', '-j', '--timeout', '--exclude', '--ignore-pattern', '--rule', '--plugin', '--parser', '--env', '-w', '--filter', '-F'])
/** Flags that select tests by name: the run is targeted. */
const NAME_FILTERS = new Set(['-t', '--testNamePattern', '--test-name-pattern', '-k', '--grep', '-g', '--testPathPattern', '--spec'])
/** Subcommands that come before a runner's own arguments. */
const SUBCOMMANDS = new Set(['run', 'watch', 'dev', 'test', 'related', 'check'])

const tokens = (text: string): string[] => text.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
const unquote = (word: string): string => word.replace(/^(["'])(.*)\1$/, '$2')
const normalDir = (dir: string): string => {
  const out = posix.normalize(unquote(dir).replace(/\\/g, '/')).replace(/\/+$/, '')
  return out === '' || out === './' ? '.' : out.replace(/^\.\//, '')
}

/** The directory a command runs in (relative to `base`, the repository root by default) and the rest of it. */
export function splitDir(command: string, base = '.'): { dir: string; body: string } {
  let rest = command.trim()
  let dir = base
  for (;;) {
    const cd = rest.match(/^cd\s+("[^"]+"|'[^']+'|[^\s&;]+)\s*&&\s*/)
    if (cd === null) break
    dir = normalDir(posix.join(dir, unquote(cd[1]!)))
    rest = rest.slice(cd[0].length)
  }
  const words = tokens(rest)
  if (['pnpm', 'npm', 'yarn'].includes(words[0] ?? '') && ['-C', '--dir', '--prefix', '--cwd'].includes(words[1] ?? '') && words[2] !== undefined) {
    dir = normalDir(posix.join(dir, unquote(words[2])))
    rest = [words[0], ...words.slice(3)].join(' ')
  }
  return { dir: normalDir(dir), body: rest }
}

/** The body as a comparable string: whitespace collapsed and `pnpm run x` (yarn, bun) read as `pnpm x`. */
export function normalizeBody(body: string): string {
  const words = tokens(body)
  if (MANAGERS.has(words[0] ?? '') && words[1] === 'run' && words[2] !== undefined) words.splice(1, 1)
  return words.join(' ')
}

/** The key two equivalent commands share: the directory they run in and the normalized body. */
export function commandKey(command: string, base = '.'): string {
  const { dir, body } = splitDir(command, base)
  return `${dir}\u0000${normalizeBody(body)}`
}

type Invocation = { manager: string | null; tool: string | null; script: string | null; args: string[]; filtered: boolean }

/** What a command body runs: a tool (vitest, tsc), or a package.json script, and the arguments after it. */
export function invocationOf(body: string): Invocation {
  let words = tokens(body)
  while (words[0] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words = words.slice(1)
  const [first = '', ...rest] = words
  let filtered = false
  const dropDashes = (args: string[]) => (args[0] === '--' ? args.slice(1) : args)
  if (RUNNERS_X.has(first)) {
    const at = rest.findIndex((word) => !word.startsWith('-'))
    return { manager: first, tool: rest[at] ?? null, script: null, args: at < 0 ? [] : rest.slice(at + 1), filtered }
  }
  if (MANAGERS.has(first) || first === 'npm') {
    let index = 0
    while (rest[index]?.startsWith('-')) {
      const flag = rest[index]!
      if (['--filter', '-F', '--workspace', '-w'].includes(flag)) {
        filtered = true
        index += 2
      } else {
        if (flag.startsWith('--filter=') || flag.startsWith('--workspace=')) filtered = true
        index += 1
      }
    }
    const verb = rest[index]
    const after = rest.slice(index + 1)
    if (verb === undefined) return { manager: first, tool: null, script: null, args: [], filtered }
    if (verb === 'exec' || verb === 'dlx') return { manager: first, tool: after[0] ?? null, script: null, args: after.slice(1), filtered }
    if (verb === 'run' || verb === 'run-script') return { manager: first, tool: null, script: after[0] ?? null, args: dropDashes(after.slice(1)), filtered }
    if (first === 'npm') return verb === 'test' || verb === 't' ? { manager: first, tool: null, script: 'test', args: dropDashes(after), filtered } : { manager: first, tool: null, script: null, args: after, filtered }
    if (KNOWN_TOOLS.has(verb)) return { manager: first, tool: verb, script: null, args: after, filtered }
    return { manager: first, tool: null, script: verb, args: dropDashes(after), filtered }
  }
  if ((first === 'python' || first === 'python3') && rest[0] === '-m') return { manager: null, tool: rest[1] ?? null, script: null, args: rest.slice(2), filtered }
  if (first === 'make' || first === 'just') return { manager: first, tool: null, script: rest[0] ?? null, args: rest.slice(1), filtered }
  return { manager: null, tool: first || null, script: null, args: rest, filtered }
}

/** The files, paths and name filters an argument list selects ('.' selects everything, so it is not one). */
function targetsOf(args: readonly string[]): { targets: string[]; nameFilter: boolean } {
  const targets: string[] = []
  let nameFilter = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--') continue
    if (arg.startsWith('-')) {
      const flag = arg.split('=')[0]!
      if (NAME_FILTERS.has(flag)) {
        nameFilter = true
        if (!arg.includes('=')) i += 1
      } else if (VALUE_FLAGS.has(flag) && !arg.includes('=')) i += 1
      continue
    }
    const word = unquote(arg)
    if (word !== '.' && word !== './') targets.push(word)
  }
  return { targets, nameFilter }
}

const TEST_SCRIPT = /(^|[:_-])(test|tests|spec|specs|e2e|integration|int|unit)([:_-]|$)|^test/
const TYPECHECK_SCRIPT = /^(typecheck|type-check|types|check-types|check:types|tsc|types:check)$/
const LINT_SCRIPT = /^(lint|format|prettier|fmt)(:.*)?$/
const BUILD_SCRIPT = /^build(:.*)?$/
const CHECK_SCRIPT = /^(check|verify|ci|validate|precommit|pre-commit|all)(:.*)?$/

const testKind = (text: string): CheckKind => (/e2e|playwright|cypress/i.test(text) ? 'e2e' : /integ|(^|[:_-])int([:_-]|$)/i.test(text) ? 'integration' : 'unit')

/** Reads one command: targeted or suite-wide, and what it checks. */
export function classifyCommand(command: string): ClassifiedCommand {
  const { dir, body } = splitDir(command)
  const key = `${dir}\u0000${normalizeBody(body)}`
  const result = (scope: ClassifiedCommand['scope'], kind: CheckKind, reason: string): ClassifiedCommand => ({ command, dir, body: normalizeBody(body), key, scope, kind, reason })
  const call = invocationOf(body)
  const { targets, nameFilter } = targetsOf(call.args)
  const selected = targets.length > 0 || nameFilter
  // Typecheck and lint are scoped when they run in a package directory, for one workspace package, or on named paths.
  const scoped = (kind: CheckKind, what: string) => (dir !== '.' || call.filtered || targets.length > 0 ? result('targeted', kind, `${what} scoped to ${targets.length > 0 ? 'named paths' : dir !== '.' ? dir : 'one workspace package'}`) : result('suite', kind, `repo-wide ${what}`))
  if (call.script !== null) {
    const name = call.script
    if (call.manager === 'turbo' || call.manager === 'nx') return result('suite', 'check', 'a task across every workspace package')
    if (TYPECHECK_SCRIPT.test(name)) return scoped('typecheck', 'typecheck')
    if (LINT_SCRIPT.test(name)) return scoped('lint', 'lint')
    if (BUILD_SCRIPT.test(name)) return result('suite', 'build', 'a full build')
    if (CHECK_SCRIPT.test(name)) return result('suite', 'check', `the \`${name}\` aggregate check`)
    if (TEST_SCRIPT.test(name)) {
      const kind = testKind(name)
      return selected ? result('targeted', kind, 'the test script restricted to named tests') : result('suite', kind, `the whole ${kind === 'unit' ? 'test' : kind} suite`)
    }
    return result('targeted', 'other', 'not a suite-wide check')
  }
  const tool = call.tool ?? ''
  if (tool === 'turbo' || tool === 'nx') return result('suite', 'check', 'a task across every workspace package')
  if (TEST_RUNNERS.has(tool)) {
    const args = SUBCOMMANDS.has(call.args[0] ?? '') ? call.args.slice(1) : call.args
    const picked = targetsOf(args)
    const kind = tool === 'playwright' || tool === 'cypress' ? 'e2e' : testKind(call.args.join(' '))
    return picked.targets.length > 0 || picked.nameFilter ? result('targeted', kind, `${tool} restricted to named tests`) : result('suite', kind, `the whole ${tool} ${kind === 'unit' ? '' : `${kind} `}suite`)
  }
  if (tool === 'go' || tool === 'cargo') {
    const [sub, ...args] = call.args
    const named = targetsOf(args).targets
    if (sub === 'test') return named.length === 0 && tool === 'cargo' ? result('suite', 'unit', 'cargo test of the whole crate') : named.some((path) => path.endsWith('...')) ? result('suite', 'unit', 'go test of every package') : result('targeted', 'unit', `${tool} test of named packages`)
    if (sub === 'build') return result('suite', 'build', 'a full build')
    if (sub === 'vet' || sub === 'clippy') return named.some((path) => path.endsWith('...')) || named.length === 0 ? result('suite', 'lint', `repo-wide ${tool} ${sub}`) : result('targeted', 'lint', `${tool} ${sub} of named packages`)
    return result('targeted', 'other', 'not a suite-wide check')
  }
  if (tool === 'tsc' || tool === 'vue-tsc') {
    if (call.args.includes('-b') || call.args.includes('--build')) return result('suite', 'build', 'a project-references build')
    const project = call.args[call.args.indexOf('-p') + 1] ?? call.args[call.args.indexOf('--project') + 1]
    if ((call.args.includes('-p') || call.args.includes('--project')) && project !== undefined && project.includes('/') && !project.startsWith('./tsconfig')) return result('targeted', 'typecheck', `typecheck scoped to ${project}`)
    return scoped('typecheck', 'typecheck')
  }
  if (tool === 'eslint' || tool === 'biome' || tool === 'prettier' || tool === 'ruff' || tool === 'mypy') return scoped('lint', tool === 'mypy' ? 'typecheck' : 'lint')
  if ((tool === 'next' || tool === 'vite') && call.args[0] === 'build') return result('suite', 'build', 'a full build')
  if (tool === 'next' && call.args[0] === 'lint') return scoped('lint', 'lint')
  return result('targeted', 'other', 'not a suite-wide check')
}

/** A path that is a test file or under a test folder. */
export const isTestPath = (path: string): boolean => /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/|_test\.(py|go)$|(^|\/)test_[^/]+\.py$|_spec\.rb$/.test(path)

const shellWord = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/**
 * The same suite restricted to a task's own test files, when that is safe: a test runner called directly
 * (vitest, jest, mocha, pytest), or a package script whose body is one `vitest run` or `jest` call, which
 * passes extra arguments on as file filters. Only the files that belong to that suite are named (an
 * integration suite gets the integration files). Null when no form is safe or no file belongs to it.
 */
export function deriveTargeted(classified: ClassifiedCommand, testFiles: readonly string[], scriptBody: (dir: string, script: string) => string | null): string | null {
  if (classified.scope !== 'suite' || (classified.kind !== 'unit' && classified.kind !== 'integration')) return null
  if (SHELL_OPERATORS.test(classified.body)) return null
  const belongs = (path: string) => (classified.kind === 'integration' ? /integ/i.test(path) : !/integ|e2e/i.test(path))
  const files = testFiles
    .filter(belongs)
    .map((path) => (classified.dir === '.' ? path : posix.relative(classified.dir, path)))
    .filter((path) => path !== '' && !path.startsWith('..'))
  if (files.length === 0) return null
  const named = files.map(shellWord).join(' ')
  const call = invocationOf(classified.body)
  if (call.tool !== null && ['vitest', 'jest', 'mocha', 'pytest'].includes(call.tool)) return `${classified.command.trim()} ${named}`
  if (call.script === null || call.manager === null || call.manager === 'make' || call.manager === 'just') return null
  const body = scriptBody(classified.dir, call.script)?.trim()
  if (body === undefined || SHELL_OPERATORS.test(body)) return null
  const single = /^(vitest\s+(run\b|.*--run\b)|jest\b)/.test(body)
  if (!single) return null
  if (call.manager === 'npm') return classified.command.includes(' -- ') ? `${classified.command.trim()} ${named}` : `${classified.command.trim()} -- ${named}`
  return `${classified.command.trim()} ${named}`
}

/** A plan task as the budget reads it. */
export type BudgetTask = { id: string; kind: string; commands: readonly string[]; testIds: readonly string[]; changes: readonly { path: string }[] }
export type BudgetTest = { id: string; path: string }

/** One command a wave runs: the plan's own, or one the driver derived from a suite-wide command. */
export type WaveCommand = { command: string; tasks: string[]; derivedFrom?: string; kept?: boolean; reason: string }

/** What one task runs, and when. */
export type TaskBudget = {
  id: string
  /** Run in the task's wave (red/green and the wave's re-run). */
  wave: WaveCommand[]
  /** Suite-wide, run once at the final verification. */
  deferred: ClassifiedCommand[]
}

/** The test files a task writes or makes pass: its tests' paths and the test files it changes. */
export function testFilesOf(task: BudgetTask, tests: readonly BudgetTest[]): string[] {
  const paths = [...tests.filter((test) => task.testIds.includes(test.id)).map((test) => test.path), ...task.changes.map((change) => change.path).filter(isTestPath)]
  return [...new Set(paths)]
}

/**
 * One task's budget. A verification task runs everything at the final verification. Otherwise a targeted
 * command runs in the wave; a suite-wide one is deferred, with the derived targeted form in the wave when
 * there is one. A task with its own tests and no safe targeted form keeps the suite-wide command in its wave
 * (`kept`), because its tests must go red and then green there: tests first is never traded for speed.
 */
export function taskBudget(task: BudgetTask, tests: readonly BudgetTest[], scriptBody: (dir: string, script: string) => string | null): TaskBudget {
  const wave: WaveCommand[] = []
  const deferred: ClassifiedCommand[] = []
  const unsure: ClassifiedCommand[] = []
  const files = testFilesOf(task, tests)
  for (const command of task.commands) {
    const classified = classifyCommand(command)
    if (task.kind === 'verification') {
      deferred.push(classified)
      continue
    }
    if (classified.scope === 'targeted') {
      wave.push({ command, tasks: [task.id], reason: classified.reason })
      continue
    }
    deferred.push(classified)
    const derived = deriveTargeted(classified, files, scriptBody)
    if (derived !== null) wave.push({ command: derived, tasks: [task.id], derivedFrom: command, reason: `\`${command}\` restricted to this task's test files` })
    else if (classified.kind === 'unit' || classified.kind === 'integration' || classified.kind === 'e2e') unsure.push(classified)
  }
  // A test file of the task that no command of its wave names still needs a run that goes red and green: the
  // suite-wide command stays in the wave for it (`kept`), deferred to the end as well.
  const named = (file: string) => wave.some((entry) => entry.command.includes(posix.basename(file)))
  const uncovered = files.filter((file) => !named(file))
  for (const classified of uncovered.length === 0 ? [] : unsure) wave.push({ command: classified.command, tasks: [task.id], kept: true, reason: `no safe targeted form of ${classified.reason}, and ${uncovered.join(', ')} must go red and green in this wave` })
  return { id: task.id, wave, deferred }
}

/** One wave's verification: the commands to re-run (each once, with the tasks that named it) and the suite-wide ones deferred. */
export type WaveBudget = { commands: WaveCommand[]; deferred: { command: string; tasks: string[]; reason: string }[]; verificationTasks: string[] }

export function waveBudget(budgets: readonly TaskBudget[], kinds: ReadonlyMap<string, string>): WaveBudget {
  const commands = new Map<string, WaveCommand>()
  const deferred = new Map<string, { command: string; tasks: string[]; reason: string }>()
  for (const budget of budgets) {
    for (const entry of budget.wave) {
      const key = commandKey(entry.command)
      const known = commands.get(key)
      if (known === undefined) commands.set(key, { ...entry, tasks: [...entry.tasks] })
      else if (!known.tasks.includes(budget.id)) known.tasks.push(budget.id)
    }
    for (const entry of budget.deferred) {
      const known = deferred.get(entry.key)
      if (known === undefined) deferred.set(entry.key, { command: entry.command, tasks: [budget.id], reason: entry.reason })
      else if (!known.tasks.includes(budget.id)) known.tasks.push(budget.id)
    }
  }
  return { commands: [...commands.values()], deferred: [...deferred.values()], verificationTasks: budgets.filter((budget) => kinds.get(budget.id) === 'verification').map((budget) => budget.id) }
}

/** A project gate check as the budget compares it: the command and the directory it runs in, relative to the repository. */
export type GateCheck = { command: string; dir: string; ciOnly: boolean; baselineDiff: boolean }

/** What the final verification does with a deferred command. */
export type FinalAction = 'run' | 'project-gate' | 'ci-only'

/** One check of the final verification. */
export type FinalCheck = {
  command: string
  dir: string
  kind: CheckKind
  /** The tasks that named it. */
  tasks: string[]
  action: FinalAction
  /** aspira.json marks the matching gate check baselineDiff: failures the base shares are pre-existing. */
  baselineDiff: boolean
  /** The file its output is saved to, for an action `run`. */
  log: string
  /** The project gate's own command it matched, as the gate names it, when it matched one. */
  gateCommand?: string
}

/** A file name for a command's saved output: its words, lower case, joined by dashes. */
export function slugOf(command: string): string {
  const slug = command.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  return slug === '' ? 'check' : slug
}

/**
 * The final verification's checks: every deferred command once (by key), in plan order. A check that aspira.json
 * marks ciOnly is not run locally. In a build-feature step (`parentRun`), a check identical to one the project
 * gate runs next (same normalized command, same directory) is deferred to the gate, which stays the hard stop;
 * a standalone run runs everything else itself.
 */
export function finalChecks(deferred: readonly { classified: ClassifiedCommand; task: string }[], options: { gate: readonly GateCheck[]; parentRun: boolean; logDir: string }): FinalCheck[] {
  const gate = new Map(options.gate.map((check) => [commandKey(check.command, check.dir), check]))
  const checks = new Map<string, FinalCheck>()
  const slugs = new Set<string>()
  for (const { classified, task } of deferred) {
    const known = checks.get(classified.key)
    if (known !== undefined) {
      if (!known.tasks.includes(task)) known.tasks.push(task)
      continue
    }
    const match = gate.get(classified.key)
    const action: FinalAction = match?.ciOnly === true ? 'ci-only' : match !== undefined && options.parentRun ? 'project-gate' : 'run'
    let slug = slugOf(classified.dir === '.' ? classified.body : `${classified.dir} ${classified.body}`)
    for (let n = 2; slugs.has(slug); n += 1) slug = `${slugOf(classified.body)}-${n}`
    slugs.add(slug)
    checks.set(classified.key, { command: classified.command, dir: classified.dir, kind: classified.kind, tasks: [task], action, baselineDiff: match?.baselineDiff === true, log: posix.join(options.logDir, `${slug}.log`), ...(match === undefined ? {} : { gateCommand: match.command }) })
  }
  return [...checks.values()]
}

/** The words a verification record uses for an action, so the driver can check the log says it. */
export const ACTION_WORDS: Record<FinalAction, string> = { run: 'exit', 'project-gate': 'deferred to project gate', 'ci-only': 'not run: CI-only' }
