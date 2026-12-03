// The verification budget's pure parts (SCOOP-66 speed): the command classifier, the derived targeted form,
// one task's and one wave's budget, and the final checks with the project gate's dedupe and ciOnly.
import { describe, expect, it } from 'vitest'
import { classifyCommand, commandKey, deriveTargeted, finalChecks, invocationOf, isTestPath, normalizeBody, slugOf, splitDir, taskBudget, testFilesOf, waveBudget, type BudgetTask } from './verify-budget.ts'

const scope = (command: string) => classifyCommand(command).scope
const kind = (command: string) => classifyCommand(command).kind

describe('splitDir and the command key', () => {
  it('reads a leading cd, nested cds and pnpm -C as the directory', () => {
    expect(splitDir('cd apps/web && pnpm test')).toEqual({ dir: 'apps/web', body: 'pnpm test' })
    expect(splitDir('cd apps && cd web && pnpm test')).toEqual({ dir: 'apps/web', body: 'pnpm test' })
    expect(splitDir('cd ./apps/web/ && pnpm test')).toEqual({ dir: 'apps/web', body: 'pnpm test' })
    expect(splitDir('pnpm -C apps/web test:integration')).toEqual({ dir: 'apps/web', body: 'pnpm test:integration' })
    expect(splitDir('cd "apps/my web" && npm test')).toEqual({ dir: 'apps/my web', body: 'npm test' })
    expect(splitDir('pnpm test')).toEqual({ dir: '.', body: 'pnpm test' })
    expect(splitDir('pnpm test', 'apps/web')).toEqual({ dir: 'apps/web', body: 'pnpm test' })
  })

  it('gives equivalent commands one key: pnpm run x is pnpm x, extra spaces do not count, the directory does', () => {
    expect(commandKey('cd apps/web &&  pnpm run   test:integration')).toBe(commandKey('pnpm test:integration', 'apps/web'))
    expect(commandKey('pnpm -C apps/web test')).toBe(commandKey('cd apps/web && pnpm test'))
    expect(commandKey('pnpm test')).not.toBe(commandKey('cd apps/web && pnpm test'))
    expect(normalizeBody('yarn run lint')).toBe('yarn lint')
    // npm's own words are not rewritten: `npm lint` is not `npm run lint`.
    expect(normalizeBody('npm run lint')).toBe('npm run lint')
  })
})

describe('invocationOf', () => {
  it('finds the tool or the script and the arguments after it', () => {
    expect(invocationOf('pnpm exec vitest run a.test.ts')).toMatchObject({ tool: 'vitest', args: ['run', 'a.test.ts'] })
    expect(invocationOf('npx vitest run')).toMatchObject({ tool: 'vitest', args: ['run'] })
    expect(invocationOf('pnpm test:integration -- a.test.ts')).toMatchObject({ script: 'test:integration', args: ['a.test.ts'] })
    expect(invocationOf('npm run test -- a.test.ts')).toMatchObject({ script: 'test', args: ['a.test.ts'] })
    expect(invocationOf('npm test')).toMatchObject({ script: 'test', args: [] })
    expect(invocationOf('pnpm --filter web test')).toMatchObject({ script: 'test', filtered: true })
    expect(invocationOf('CI=1 pnpm vitest')).toMatchObject({ tool: 'vitest' })
    expect(invocationOf('python -m pytest tests/a_test.py')).toMatchObject({ tool: 'pytest', args: ['tests/a_test.py'] })
  })
})

describe('classifyCommand: targeted or suite-wide', () => {
  it.each([
    'pnpm exec vitest run',
    'cd apps/web && pnpm exec vitest run',
    'npx vitest run --config vitest.config.ts',
    'pnpm vitest',
    'pnpm test',
    'npm test',
    'npm run test',
    'yarn test',
    'pnpm test:integration',
    'cd apps/web && pnpm test:integration',
    'pnpm --filter web test',
    'pnpm test:e2e',
    'npx playwright test',
    'pnpm exec jest',
    'pytest',
    'go test ./...',
    'cargo test',
    'pnpm build',
    'next build',
    'pnpm check',
    'turbo run test',
    'pnpm typecheck',
    'tsc --noEmit',
    'pnpm lint',
    'eslint .',
    'pnpm -r typecheck',
  ])('%s is suite-wide', (command) => expect(scope(command)).toBe('suite'))

  it.each([
    'pnpm exec vitest run lib/a.test.ts',
    'cd apps/web && pnpm exec vitest run lib/stripe/promo-code.test.ts app/api/promo',
    'npx vitest run --config vitest.config.ts lib/a.test.ts',
    'pnpm test -- src/a.test.ts',
    'pnpm test:integration __tests__/integration/x.integration.test.ts',
    'pnpm exec vitest run -t "applies the coupon"',
    'pytest tests/test_a.py::test_x',
    'pytest -k coupon',
    'go test ./internal/coupons',
    'npx playwright test e2e/coupons.spec.ts',
    'cd apps/web && pnpm typecheck',
    'pnpm --filter web typecheck',
    'tsc --noEmit -p apps/web/tsconfig.json',
    'eslint src/a.ts',
    'cd apps/web && pnpm lint',
    'kit db migrate --name add_coupons',
    'pnpm prisma generate',
    'pnpm db:seed',
    'echo done',
  ])('%s is targeted', (command) => expect(scope(command)).toBe('targeted'))

  it('names what a command checks', () => {
    expect(kind('pnpm test:integration')).toBe('integration')
    expect(kind('pnpm test:int')).toBe('integration')
    expect(kind('pnpm test:e2e')).toBe('e2e')
    expect(kind('npx playwright test')).toBe('e2e')
    expect(kind('pnpm exec vitest run')).toBe('unit')
    expect(kind('pnpm exec vitest run -c vitest.integration.config.ts')).toBe('integration')
    expect(kind('pnpm typecheck')).toBe('typecheck')
    expect(kind('pnpm lint')).toBe('lint')
    expect(kind('pnpm build')).toBe('build')
    expect(kind('pnpm check')).toBe('check')
    expect(kind('pnpm prisma generate')).toBe('other')
  })

  it('reads a config file value as a flag value, not as a test file', () => {
    expect(scope('pnpm exec vitest run -c vitest.integration.config.ts')).toBe('suite')
    expect(scope('pnpm exec vitest run --config=vitest.integration.config.ts')).toBe('suite')
  })
})

describe('deriveTargeted', () => {
  const scripts: Record<string, Record<string, string>> = {
    'apps/web': { test: 'vitest run', 'test:integration': 'vitest run -c vitest.integration.config.ts', 'test:e2e': 'playwright test', 'test:all': 'pnpm test && pnpm test:integration', watch: 'vitest' },
    '.': { test: 'jest', check: 'pnpm lint && pnpm test' },
  }
  const body = (dir: string, script: string) => scripts[dir]?.[script] ?? null
  const files = ['apps/web/lib/a.test.ts', 'apps/web/__tests__/integration/b.integration.test.ts', 'apps/web/app/(admin)/c.test.tsx']

  it('restricts a runner called directly to the task test files of that suite, relative to its directory, quoted when needed', () => {
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm exec vitest run'), files, body)).toBe("cd apps/web && pnpm exec vitest run lib/a.test.ts 'app/(admin)/c.test.tsx'")
  })

  it('restricts a script whose body is one vitest run call, and names only the integration files for an integration suite', () => {
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm test:integration'), files, body)).toBe('cd apps/web && pnpm test:integration __tests__/integration/b.integration.test.ts')
    expect(deriveTargeted(classifyCommand('npm test'), ['src/a.test.ts'], body)).toBe('npm test -- src/a.test.ts')
  })

  it('derives nothing when it would not be safe or would select nothing', () => {
    // A script that chains commands, a watch-mode script, an e2e suite, a build, a file outside the directory, shell syntax.
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm test:all'), files, body)).toBeNull()
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm watch'), files, body)).toBeNull()
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm test:e2e'), files, body)).toBeNull()
    expect(deriveTargeted(classifyCommand('pnpm build'), files, body)).toBeNull()
    expect(deriveTargeted(classifyCommand('cd apps/mobile && pnpm exec vitest run'), files, body)).toBeNull()
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm exec vitest run | tail -5'), files, body)).toBeNull()
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm test:integration'), ['apps/web/lib/a.test.ts'], body)).toBeNull()
    expect(deriveTargeted(classifyCommand('cd apps/web && pnpm exec vitest run lib/a.test.ts'), files, body)).toBeNull()
  })
})

describe('taskBudget and waveBudget', () => {
  const tests = [{ id: 'T1', path: 'apps/web/lib/a.test.ts' }, { id: 'T2', path: 'apps/web/__tests__/integration/b.integration.test.ts' }]
  const body = (_dir: string, script: string) => ({ 'test:integration': 'vitest run -c vitest.integration.config.ts', 'test:legacy': 'node scripts/run-tests.js' })[script] ?? null
  const t = (id: string, kind: string, commands: string[], testIds: string[] = [], changes: string[] = []): BudgetTask => ({ id, kind, commands, testIds, changes: changes.map((path) => ({ path })) })

  it('finds a task\'s test files from its tests and the test files it changes', () => {
    expect(testFilesOf(t('P1', 'implementation', [], ['T1'], ['apps/web/lib/a.ts', 'apps/web/lib/z.spec.ts']), tests)).toEqual(['apps/web/lib/a.test.ts', 'apps/web/lib/z.spec.ts'])
    expect([isTestPath('a/__tests__/x.ts'), isTestPath('a/b.test.tsx'), isTestPath('tests/test_a.py'), isTestPath('a/b.ts')]).toEqual([true, true, true, false])
  })

  it('keeps a targeted command in the wave and defers a suite-wide one with its derived form in the wave', () => {
    const budget = taskBudget(t('P2', 'implementation', ['cd apps/web && pnpm exec vitest run lib/a.test.ts', 'cd apps/web && pnpm test:integration'], ['T1', 'T2']), tests, body)
    expect(budget.wave.map((w) => w.command)).toEqual(['cd apps/web && pnpm exec vitest run lib/a.test.ts', 'cd apps/web && pnpm test:integration __tests__/integration/b.integration.test.ts'])
    expect(budget.wave[1]).toMatchObject({ derivedFrom: 'cd apps/web && pnpm test:integration' })
    expect(budget.deferred.map((d) => d.command)).toEqual(['cd apps/web && pnpm test:integration'])
  })

  it('defers a suite-wide command of a task with no tests of its own, with nothing in the wave', () => {
    const budget = taskBudget(t('P8', 'implementation', ['cd apps/web && pnpm prisma generate', 'cd apps/web && pnpm test:integration']), tests, body)
    expect(budget.wave.map((w) => w.command)).toEqual(['cd apps/web && pnpm prisma generate'])
    expect(budget.deferred.map((d) => d.command)).toEqual(['cd apps/web && pnpm test:integration'])
  })

  it('keeps the suite-wide command in the wave, and still at the end, when the task\'s tests have no other run (tests first is never traded away)', () => {
    const budget = taskBudget(t('P7', 'tests', ['cd apps/web && pnpm test:legacy'], ['T1']), tests, body)
    expect(budget.wave).toEqual([expect.objectContaining({ command: 'cd apps/web && pnpm test:legacy', kept: true })])
    expect(budget.deferred.map((d) => d.command)).toEqual(['cd apps/web && pnpm test:legacy'])
  })

  it('does not keep a suite when a targeted command already runs the task\'s tests', () => {
    const budget = taskBudget(t('P6', 'implementation', ['cd apps/web && pnpm exec vitest run lib/a.test.ts', 'cd apps/web && pnpm test:legacy'], ['T1']), tests, body)
    expect(budget.wave.map((w) => w.command)).toEqual(['cd apps/web && pnpm exec vitest run lib/a.test.ts'])
    expect(budget.deferred.map((d) => d.command)).toEqual(['cd apps/web && pnpm test:legacy'])
  })

  it('sends every command of a verification task to the final verification', () => {
    const budget = taskBudget(t('P9', 'verification', ['pnpm test', 'cd apps/web && pnpm typecheck', 'kit db check']), tests, body)
    expect(budget.wave).toEqual([])
    expect(budget.deferred.map((d) => d.command)).toEqual(['pnpm test', 'cd apps/web && pnpm typecheck', 'kit db check'])
  })

  it('lists each wave command once with every task that names it, and each deferred one once', () => {
    const a = taskBudget(t('P1', 'tests', ['cd apps/web && pnpm exec vitest run lib/a.test.ts'], ['T1']), tests, body)
    const b = taskBudget(t('P2', 'implementation', ['cd apps/web &&  pnpm exec vitest run lib/a.test.ts', 'pnpm test'], ['T1']), tests, body)
    const c = taskBudget(t('P3', 'implementation', ['pnpm run test']), tests, body)
    const v = taskBudget(t('P4', 'verification', ['pnpm test']), tests, body)
    const wave = waveBudget([a, b, c, v], new Map([['P1', 'tests'], ['P2', 'implementation'], ['P3', 'implementation'], ['P4', 'verification']]))
    expect(wave.commands).toEqual([expect.objectContaining({ command: 'cd apps/web && pnpm exec vitest run lib/a.test.ts', tasks: ['P1', 'P2'] })])
    expect(wave.deferred).toEqual([expect.objectContaining({ command: 'pnpm test', tasks: ['P2', 'P3', 'P4'] })])
    expect(wave.verificationTasks).toEqual(['P4'])
  })
})

describe('finalChecks', () => {
  const deferred = ['cd apps/web && pnpm exec vitest run', 'cd apps/web && pnpm test:integration', 'cd apps/web && pnpm run test:integration', 'cd apps/web && pnpm lint', 'cd apps/web && pnpm test:e2e', 'pnpm exec vitest run'].map((command, i) => ({ classified: classifyCommand(command), task: `P${i + 1}` }))
  const gate = [
    { command: 'pnpm exec vitest run', dir: 'apps/web', ciOnly: false, baselineDiff: false },
    { command: 'pnpm test:integration', dir: 'apps/web', ciOnly: false, baselineDiff: true },
    { command: 'pnpm test:e2e', dir: 'apps/web', ciOnly: true, baselineDiff: false },
  ]

  it('lists every deferred command once, in plan order, with the tasks that named it and a log file each', () => {
    const checks = finalChecks(deferred, { gate: [], parentRun: false, logDir: '/run/verify' })
    expect(checks.map((c) => [c.command, c.tasks, c.action])).toEqual([
      ['cd apps/web && pnpm exec vitest run', ['P1'], 'run'],
      ['cd apps/web && pnpm test:integration', ['P2', 'P3'], 'run'],
      ['cd apps/web && pnpm lint', ['P4'], 'run'],
      ['cd apps/web && pnpm test:e2e', ['P5'], 'run'],
      ['pnpm exec vitest run', ['P6'], 'run'],
    ])
    expect(checks.map((c) => c.log)).toEqual(['/run/verify/apps-web-pnpm-exec-vitest-run.log', '/run/verify/apps-web-pnpm-test-integration.log', '/run/verify/apps-web-pnpm-lint.log', '/run/verify/apps-web-pnpm-test-e2e.log', '/run/verify/pnpm-exec-vitest-run.log'])
  })

  it('standalone: runs every check but a ciOnly one, even one the gate names', () => {
    const checks = finalChecks(deferred, { gate, parentRun: false, logDir: '/v' })
    expect(checks.map((c) => c.action)).toEqual(['run', 'run', 'run', 'ci-only', 'run'])
    expect(checks[1]).toMatchObject({ baselineDiff: true, gateCommand: 'pnpm test:integration' })
  })

  it('in a build-feature step: a check identical to a gate check (same command, same directory) is left to the gate; the root one is not the same check', () => {
    const checks = finalChecks(deferred, { gate, parentRun: true, logDir: '/v' })
    expect(checks.map((c) => c.action)).toEqual(['project-gate', 'project-gate', 'run', 'ci-only', 'run'])
  })

  it('makes a file name of a command', () => {
    expect(slugOf('cd apps/web && pnpm test:integration')).toBe('cd-apps-web-pnpm-test-integration')
    expect(slugOf('&&')).toBe('check')
  })
})
