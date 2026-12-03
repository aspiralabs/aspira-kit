// Test and benchmark support (SCOOP-66 speed): a SCOOP-66-shaped build (13 tasks; wave 1 has four worker lanes,
// then a chain of four single-lane waves the orchestrator builds itself, then the verification task) and a small
// S-size one, each as a real temp git repository with a spec, a knowledge folder written by hand, and the plan
// and parallelization the session would write. `drive` steps any runLocal (this one, or an older copy for the
// dry run's "before") from the first stage to the final verification stage, writing what the session would
// write at each stage, and keeps every prompt. No model call, no network.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** The shape of runLocal this helper drives: the current one, or an older copy loaded from git. */
export type AnyRunLocal = (input: { source: string; parentRun?: boolean }, deps: { packageDir: string; env: Record<string, string | undefined> }) => Promise<AnyResult>
export type AnyResult = { pending: boolean; status?: string; stage?: string; wave?: number; waves?: number[]; reason?: string; tasks?: { id: string; agent: string; prompt: string; output: string }[] }

type Change = { operation: 'create' | 'modify'; path: string; symbols: string[]; instructions: string; evidence: string[] }
type Task = { id: string; title: string; kind: string; featureIds: string[]; dependsOn: string[]; testIds: string[]; changes: Change[]; commands: string[]; outcome: string }
type Test = { id: string; kind: 'unit' | 'integration'; path: string; featureIds: string[]; setup: string; action: string; assertions: string[] }
type LaneSpec = { id: string; tasks: string[]; worker: boolean; writeScope: string[]; rules: string[] }
export type Fixture = { name: string; files: Record<string, string>; plan: { summary: string; tests: Test[]; tasks: Task[]; decisions: unknown[]; gaps: unknown[] }; parallelization: { waves: { lanes: LaneSpec[] }[] }; aspira: Record<string, unknown> }

const change = (operation: Change['operation'], path: string): Change => ({ operation, path, symbols: ['x'], instructions: `Change ${path}.`, evidence: ['apps/web/package.json:1'] })
const task = (id: string, title: string, kind: string, features: string[], dependsOn: string[], testIds: string[], changes: Change[], commands: string[]): Task => ({ id, title, kind, featureIds: features, dependsOn, testIds, changes, commands, outcome: `${title} holds.` })
const test = (id: string, kind: Test['kind'], path: string, features: string[]): Test => ({ id, kind, path, featureIds: features, setup: 's', action: 'a', assertions: ['holds'] })
const web = (command: string) => `cd apps/web && ${command}`

/** A pnpm monorepo with the app in apps/web: its unit suite, Docker-backed integration suite, typecheck and lint, as SCOOP-66's scoopline. */
const MONOREPO: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'scoopline', private: true, scripts: { check: 'turbo run check' } }),
  'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
  'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
  'AGENTS.md': '# Scoopline\n',
  'apps/web/package.json': JSON.stringify({ name: 'web', scripts: { test: 'vitest run', 'test:integration': 'vitest run -c vitest.integration.config.ts', 'test:e2e': 'playwright test', typecheck: 'tsc --noEmit', lint: 'eslint .' } }),
  'apps/web/prisma/schema.prisma': 'model Plan { id String @id }\n',
  'apps/web/lib/stripe/promo-code.ts': 'export const promo = 1\n',
  'apps/web/components/layout/nav-items.ts': 'export const nav = []\n',
}

/** SCOOP-66 as it ran: 13 tasks, 6 waves (wave 1: four worker lanes; waves 2-5: one orchestrator lane each; wave 6: verification). */
export const SCOOP66: Fixture = {
  name: 'SCOOP-66-like (M, 13 tasks)',
  files: MONOREPO,
  aspira: {
    board: 'https://www.notion.so/Feature-Board-0123456789abcdef0123456789abcdef',
    gates: [
      { cwd: 'apps/web', command: 'pnpm exec vitest run' },
      { cwd: 'apps/web', command: 'pnpm test:integration', baselineDiff: true },
      { cwd: 'apps/web', command: 'pnpm typecheck' },
      { cwd: 'apps/web', command: 'pnpm test:e2e', ciOnly: true },
    ],
  },
  plan: {
    summary: 'Platform coupons: multi-plan promo lookup, in-app redeem, admin coupon CRUD and page.',
    tests: [
      test('T1', 'unit', 'apps/web/lib/stripe/promo-code.test.ts', ['F1']),
      test('T2', 'unit', 'apps/web/app/api/promo/redeem.test.ts', ['F2']),
      test('T3', 'integration', 'apps/web/__tests__/integration/admin-coupons.integration.test.ts', ['F3']),
      test('T4', 'unit', 'apps/web/lib/stripe/coupons.test.ts', ['F3']),
      test('T5', 'unit', 'apps/web/components/modals/admin/coupon-editor-modal.test.tsx', ['F4']),
    ],
    tasks: [
      task('P1', 'promo lookup tests', 'tests', ['F1'], [], ['T1'], [change('create', 'apps/web/lib/stripe/promo-code.test.ts')], [web('pnpm exec vitest run lib/stripe/promo-code.test.ts')]),
      task('P2', 'multi-plan promo lookup', 'implementation', ['F1'], ['P1'], ['T1'], [change('modify', 'apps/web/lib/stripe/promo-code.ts')], [web('pnpm exec vitest run lib/stripe/promo-code.test.ts'), web('pnpm typecheck')]),
      task('P3', 'promo validate route', 'implementation', ['F1'], ['P2'], ['T1'], [change('create', 'apps/web/app/api/promo/validate/route.ts')], [web('pnpm exec vitest run')]),
      task('P4', 'yearly discount drop', 'implementation', ['F1'], ['P3'], [], [change('create', 'apps/web/lib/stripe/yearly.ts')], [web('pnpm exec vitest run'), web('pnpm typecheck')]),
      task('P5', 'redeem tests', 'tests', ['F2'], [], ['T2'], [change('create', 'apps/web/app/api/promo/redeem.test.ts')], [web('pnpm exec vitest run app/api/promo/redeem.test.ts')]),
      task('P6', 'in-app redeem', 'implementation', ['F2'], ['P5'], ['T2'], [change('create', 'apps/web/app/api/promo/redeem/route.ts')], [web('pnpm exec vitest run app/api/promo/redeem.test.ts'), web('pnpm test:integration')]),
      task('P7', 'admin coupons integration tests', 'tests', ['F3'], [], ['T3'], [change('create', 'apps/web/__tests__/integration/admin-coupons.integration.test.ts')], [web('pnpm test:integration')]),
      task('P8', 'Coupon model and migration', 'implementation', ['F3'], ['P7'], [], [change('modify', 'apps/web/prisma/schema.prisma'), change('create', 'apps/web/prisma/migrations/20261203190000_add_coupons/migration.sql')], [web('pnpm prisma generate'), web('pnpm test:integration')]),
      task('P9', 'coupon service', 'implementation', ['F3'], ['P8'], ['T4'], [change('create', 'apps/web/lib/stripe/coupons.ts'), change('create', 'apps/web/lib/stripe/coupons.test.ts')], [web('pnpm exec vitest run lib/stripe/coupons.test.ts'), web('pnpm exec vitest run')]),
      task('P10', 'admin coupon endpoints', 'implementation', ['F3'], ['P9'], ['T3'], [change('create', 'apps/web/app/api/admin/coupons/route.ts')], [web('pnpm test:integration'), web('pnpm typecheck')]),
      task('P11', 'coupon editor tests', 'tests', ['F4'], [], ['T5'], [change('create', 'apps/web/components/modals/admin/coupon-editor-modal.test.tsx')], [web('pnpm exec vitest run components/modals/admin/coupon-editor-modal.test.tsx')]),
      task('P12', 'admin coupons page', 'implementation', ['F4'], ['P10', 'P11'], ['T5'], [change('create', 'apps/web/components/modals/admin/coupon-editor-modal.tsx'), change('modify', 'apps/web/components/layout/nav-items.ts')], [web('pnpm exec vitest run components/modals/admin/coupon-editor-modal.test.tsx'), web('pnpm exec vitest run'), web('pnpm typecheck')]),
      task('P13', 'verification', 'verification', ['F1', 'F2', 'F3', 'F4'], ['P4', 'P6', 'P12'], [], [], [web('pnpm exec vitest run'), web('pnpm test:integration'), web('pnpm typecheck'), web('pnpm lint'), web('pnpm test:e2e')]),
    ],
    decisions: [],
    gaps: [],
  },
  parallelization: {
    waves: [
      {
        lanes: [
          { id: 'A', tasks: ['P1', 'P2', 'P3', 'P4'], worker: true, writeScope: ['apps/web/lib/stripe/promo-code.test.ts', 'apps/web/lib/stripe/promo-code.ts', 'apps/web/app/api/promo/validate/route.ts', 'apps/web/lib/stripe/yearly.ts'], rules: ['TS-001 MUST be typed.'] },
          { id: 'B', tasks: ['P5', 'P6'], worker: true, writeScope: ['apps/web/app/api/promo/redeem.test.ts', 'apps/web/app/api/promo/redeem/route.ts'], rules: ['TS-001 MUST be typed.'] },
          { id: 'C', tasks: ['P7'], worker: true, writeScope: ['apps/web/__tests__/integration/admin-coupons.integration.test.ts'], rules: [] },
          { id: 'D', tasks: ['P11'], worker: true, writeScope: ['apps/web/components/modals/admin/coupon-editor-modal.test.tsx'], rules: [] },
        ],
      },
      { lanes: [{ id: 'E', tasks: ['P8'], worker: false, writeScope: ['apps/web/prisma/schema.prisma', 'apps/web/prisma/migrations/20261203190000_add_coupons/migration.sql'], rules: ['REV-001 read gotchas.'] }] },
      { lanes: [{ id: 'F', tasks: ['P9'], worker: false, writeScope: ['apps/web/lib/stripe/coupons.ts', 'apps/web/lib/stripe/coupons.test.ts'], rules: [] }] },
      { lanes: [{ id: 'G', tasks: ['P10'], worker: false, writeScope: ['apps/web/app/api/admin/coupons/route.ts'], rules: [] }] },
      { lanes: [{ id: 'H', tasks: ['P12'], worker: false, writeScope: ['apps/web/components/modals/admin/coupon-editor-modal.tsx', 'apps/web/components/layout/nav-items.ts'], rules: [] }] },
      { lanes: [{ id: 'V', tasks: ['P13'], worker: false, writeScope: [], rules: [] }] },
    ],
  },
}

/** An S-size build: one package, two features, two worker lanes, then the verification task. */
export const SMALL: Fixture = {
  name: 'S (5 tasks)',
  files: {
    'package.json': JSON.stringify({ name: 'cart', scripts: { test: 'vitest run', typecheck: 'tsc --noEmit', lint: 'eslint .' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'AGENTS.md': '# Cart\n',
    'src/price.ts': 'export const price = 1\n',
  },
  aspira: { board: 'https://www.notion.so/Feature-Board-0123456789abcdef0123456789abcdef' },
  plan: {
    summary: 'Cart totals and badge.',
    tests: [test('T1', 'unit', 'src/price.test.ts', ['F1']), test('T2', 'unit', 'src/badge.test.ts', ['F2'])],
    tasks: [
      task('P1', 'price tests', 'tests', ['F1'], [], ['T1'], [change('create', 'src/price.test.ts')], ['pnpm test']),
      task('P2', 'badge tests', 'tests', ['F2'], [], ['T2'], [change('create', 'src/badge.test.ts')], ['pnpm exec vitest run src/badge.test.ts']),
      task('P3', 'price', 'implementation', ['F1'], ['P1'], ['T1'], [change('modify', 'src/price.ts')], ['pnpm test', 'pnpm typecheck']),
      task('P4', 'badge', 'implementation', ['F2'], ['P2'], ['T2'], [change('create', 'src/badge.ts')], ['pnpm exec vitest run src/badge.test.ts']),
      task('P5', 'verify', 'verification', ['F1', 'F2'], ['P3', 'P4'], [], [], ['pnpm test', 'pnpm typecheck', 'pnpm lint']),
    ],
    decisions: [],
    gaps: [],
  },
  parallelization: {
    waves: [
      { lanes: [{ id: 'A', tasks: ['P1', 'P3'], worker: true, writeScope: ['src/price.test.ts', 'src/price.ts'], rules: ['TS-001 MUST be typed.'] }, { id: 'B', tasks: ['P2', 'P4'], worker: true, writeScope: ['src/badge.test.ts', 'src/badge.ts'], rules: [] }] },
      { lanes: [{ id: 'V', tasks: ['P5'], worker: false, writeScope: [], rules: [] }] },
    ],
  },
}

const id = (n: number) => `3e73e59b2258${String(n).padStart(20, '0')}`
const url = (n: number) => `https://app.notion.com/p/${id(n)}`
const header = (title: string, n: number) => `<!-- ${title} · ${url(n)} · fetched 2026-10-05T00:00:00.000Z -->\n\n`
/** The knowledge env every fixture run uses: the index page, no token (the folder is written by hand). */
export const KNOWLEDGE_ENV = { KNOWLEDGE_PAGE: url(1) }

/** The knowledge folder load-knowledge would leave: the index, the two required pages and three topic pages. */
export async function writeKnowledge(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'INDEX.md'), `${header('Engineering', 1)}<page url="${url(2)}">Agent Instructions</page>\n`)
  await writeFile(join(dir, 'agent-instructions.md'), `${header('Agent Instructions', 2)}TS-001 MUST be typed.\n<table header-row="true">\n<tr><td>Any code change</td><td><mention-page url="${url(10)}"/>, <mention-page url="${url(11)}"/></td></tr>\n</table>\nLessons go to <mention-page url="${url(99)}"/>.\n${'Agent rule prose. '.repeat(300)}\n`)
  await writeFile(join(dir, 'review-verification.md'), `${header('Review Verification', 3)}REV-001 read gotchas.\n${'Review rule prose. '.repeat(200)}\n`)
  await writeFile(join(dir, 'common-patterns.md'), `${header('Common Patterns', 10)}CP-001 small functions.\n`)
  await writeFile(join(dir, 'testing-standards.md'), `${header('Testing Standards', 11)}TEST-001 tests first.\n`)
  await writeFile(join(dir, 'approved-technologies.md'), `${header('Approved Technologies', 12)}| Name | Status |\n| --- | --- |\n| Zod | Adopt |\n`)
}

export type Made = { dir: string; repo: string; work: string; spec: string; git: (...args: string[]) => Promise<string>; cleanup: () => Promise<void> }

/** The fixture as a temp git repository on a feature branch, its spec, and the knowledge folder; `aspira: false` leaves aspira.json out. */
export async function makeRepo(fixture: Fixture, options: { aspira?: boolean } = {}): Promise<Made> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'implementor-run-')))
  const repo = join(dir, 'repo')
  await exec('git', ['init', '-q', '-b', 'feat/coupons', repo])
  const git = async (...args: string[]) => (await exec('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])).stdout.trim()
  await git('config', 'init.defaultBranch', 'main')
  const files = { ...fixture.files, 'specs/coupons/spec.md': '# Coupons\n\n- [ ] F1\n- [ ] F2\n- [ ] F3\n- [ ] F4\n', ...(options.aspira === false ? {} : { 'aspira.json': JSON.stringify(fixture.aspira, null, 2) }) }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true })
    await writeFile(join(repo, path), text)
  }
  await git('add', '.')
  await git('commit', '-qm', 'init')
  const work = join(repo, 'specs/coupons/implementation')
  await writeKnowledge(join(work, 'implementation.local/knowledge'))
  return { dir, repo, work, spec: join(repo, 'specs/coupons/spec.md'), git, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

/** One stage the drive saw: its id and kind, the waves it covered, and its prompt files' text by task id. */
export type SeenStage = { stage: string; waves: number[]; prompts: { id: string; agent: string; text: string }[] }

/**
 * Steps `run` from the first stage to the pending final verification stage, writing what the session would: the
 * plan, the parallelization, each worker's report, and for each wave-commit stage a commit and the record of
 * every wave the stage covers. Returns every stage seen, with its prompts.
 */
export async function drive(run: AnyRunLocal, fixture: Fixture, made: Made, options: { packageDir: string; parentRun?: boolean }): Promise<SeenStage[]> {
  const seen: SeenStage[] = []
  for (let guard = 0; guard < 40; guard += 1) {
    const result = await run({ source: made.spec, ...(options.parentRun === true ? { parentRun: true } : {}) }, { packageDir: options.packageDir, env: KNOWLEDGE_ENV })
    if (!result.pending || result.tasks === undefined) throw new Error(`the run ended before its final verification: ${JSON.stringify(result)}`)
    const waves = result.waves ?? (result.wave === undefined ? [] : [result.wave])
    seen.push({ stage: result.stage ?? '', waves, prompts: await Promise.all(result.tasks.map(async (t) => ({ id: t.id, agent: t.agent, text: await readFile(t.prompt, 'utf8') }))) })
    const first = result.tasks[0]!
    if (result.tasks.some((t) => (t as { error?: string }).error !== undefined)) throw new Error(`a stage output was refused: ${JSON.stringify(result.tasks)}`)
    if (result.stage === 'verification') return seen
    if (result.stage === 'plan') {
      await mkdir(made.work, { recursive: true })
      await writeFile(join(made.work, 'plan.md'), '# Plan\n')
      await writeFile(first.output, JSON.stringify(fixture.plan))
    } else if (result.stage === 'parallelize') await writeFile(first.output, JSON.stringify(fixture.parallelization))
    else if (result.stage === 'wave') {
      for (const t of result.tasks) {
        const lane = fixture.parallelization.waves[result.wave! - 1]!.lanes.find((l) => t.id === `wave-${result.wave}-${l.id}`)!
        await writeFile(t.output, JSON.stringify({ tasks: lane.tasks.map((x) => ({ id: x, status: 'done' })), filesChanged: lane.writeScope, red: 'failed as planned', green: [{ command: 'vitest', exitCode: 0 }], deviations: [], blockers: [] }))
      }
    } else if (result.stage === 'wave-commit') {
      for (const n of waves) {
        await made.git('commit', '-q', '--allow-empty', '-m', `wave ${n}`)
        const sha = await made.git('rev-parse', 'HEAD')
        const tasks = fixture.parallelization.waves[n - 1]!.lanes.flatMap((l) => l.tasks)
        await writeFile(join(dirname(first.output), `wave-${n}.json`), JSON.stringify({ status: 'committed', commit: sha, tasks: tasks.map((x) => ({ id: x, status: 'done' })) }))
      }
    } else throw new Error(`unexpected stage ${result.stage}`)
  }
  throw new Error('the drive did not reach the final verification')
}
