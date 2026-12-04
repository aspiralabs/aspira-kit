// The verification budget and the compact packet through runLocal (SCOOP-66 speed), on a SCOOP-66-shaped build:
// a wave's verification lists only targeted commands; the single-lane chain after wave 1 is one stage; the final
// verification lists each suite-wide command once; in a build-feature step the project gate's own checks are left
// to the gate, and a ciOnly one is never run; a standalone run runs everything; the log's verification record is
// checked; and every orchestrator prompt keeps every section it names and the hard rules.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { procedureHeading, runLocal, type LocalResult } from './local.ts'
import { ALWAYS_ON, DISCIPLINE, procedureSections, headingMatches } from './procedure-packet.ts'
import { drive, makeRepo, KNOWLEDGE_ENV, SCOOP66, SMALL, type AnyRunLocal, type Made, type SeenStage } from './run-fixture.test-helper.ts'

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '../..')
const PROCEDURE = 'agent/skills/aspira-implementor/SKILL.md'
const run = runLocal as unknown as AnyRunLocal

const made: Made[] = []
afterEach(async () => {
  for (const m of made.splice(0)) await m.cleanup()
})

async function build(fixture = SCOOP66, options: { parentRun?: boolean; aspira?: boolean } = {}): Promise<{ m: Made; stages: SeenStage[] }> {
  const m = await makeRepo(fixture, { aspira: options.aspira ?? true })
  made.push(m)
  const stages = await drive(run, fixture, m, { packageDir: PACKAGE, ...(options.parentRun === undefined ? {} : { parentRun: options.parentRun }) })
  return { m, stages }
}
const promptOf = (stages: SeenStage[], stage: string) => stages.find((s) => s.stage === stage)!.prompts[0]!.text
/** The lines of a wave's "Verify the wave" list in a wave-commit prompt. */
const verifyLines = (text: string, wave: number): string[] => {
  const block = text.slice(text.indexOf(`### Wave ${wave}:`))
  const start = block.indexOf('Verify the wave')
  return block.slice(start, block.indexOf('\n\n', start)).split('\n').slice(1)
}
const count = (text: string, needle: string) => text.split(needle).length - 1

describe('SCOOP-66-shaped build, standalone', () => {
  it('runs wave 1 as four workers, then waves 1-6 as one wave-commit stage, then the verification', async () => {
    const { stages } = await build()
    expect(stages.map((s) => [s.stage, s.waves])).toEqual([['plan', []], ['parallelize', []], ['wave', [1]], ['wave-commit', [1, 2, 3, 4, 5, 6]], ['verification', []]])
    expect(stages[2]!.prompts.map((p) => p.id)).toEqual(['wave-1-A', 'wave-1-B', 'wave-1-C', 'wave-1-D'])
  })

  it('briefs each worker with its targeted commands and the suite-wide ones it must not run', async () => {
    const { stages } = await build()
    const [a, b, c] = stages[2]!.prompts.map((p) => p.text) as [string, string, string]
    // Lane A: P3 and P4 name the whole unit suite; P3's tests get it restricted to their file, the suite itself is the orchestrator's.
    expect(a).toContain('- `cd apps/web && pnpm exec vitest run lib/stripe/promo-code.test.ts` (P1, P2, P3)')
    expect(a).toContain('- Do not run these suite-wide commands; the orchestrator runs each once at the final verification:\n    - `cd apps/web && pnpm exec vitest run`')
    // Lane B: P6's unit test has its own run, so the integration suite is not run there at all.
    expect(b).toContain('    - `cd apps/web && pnpm test:integration`')
    const run = b.slice(b.indexOf('Run these for red and green:'), b.indexOf('Do not run these'))
    expect(run).not.toContain('pnpm test:integration')
    // Lane C: an integration tests task gets the integration suite restricted to its one file, for red.
    expect(c).toContain('- `cd apps/web && pnpm test:integration __tests__/integration/admin-coupons.integration.test.ts` (P7): `cd apps/web && pnpm test:integration` restricted to')
  })

  it('verifies each wave with targeted commands only and defers every suite-wide one, naming it', async () => {
    const { stages } = await build()
    const text = promptOf(stages, 'wave-commit')
    for (const wave of [1, 2, 3, 4, 5, 6]) {
      const lines = verifyLines(text, wave).filter((line) => line.startsWith('- `'))
      for (const line of lines) {
        expect(line).not.toMatch(/^- `cd apps\/web && pnpm (exec vitest run|test:integration)` \(/)
      }
    }
    expect(verifyLines(text, 2).join('\n')).toContain('`cd apps/web && pnpm prisma generate` (P8)')
    expect(verifyLines(text, 4).join('\n')).toContain('`cd apps/web && pnpm test:integration __tests__/integration/admin-coupons.integration.test.ts` (P10)')
    expect(text).toContain("- Deferred to the final verification, run once there (suite-wide; do not run them in this wave): `cd apps/web && pnpm test:integration` (P8;")
    expect(text).toContain('- P13: the plan\'s verification task.')
    // The scoped typecheck and lint of the package each wave writes, never the repo-wide ones.
    expect(text).toContain('- Then the typecheck and lint scoped to the packages this wave writes (apps/web): `cd apps/web && pnpm typecheck`, `cd apps/web && pnpm lint`.')
  })

  it('hands the chain the tasks it builds, verbatim, and pre-fills each wave\'s bookkeeping', async () => {
    const { stages, m } = await build()
    const text = promptOf(stages, 'wave-commit')
    expect(text).toContain('"id": "P8"')
    expect(text).toContain('"id": "P12"')
    // Worker lanes' tasks are in their reports, not pasted again.
    expect(text).not.toContain('"id": "P1"')
    for (const n of [1, 2, 3, 4, 5, 6]) expect(text).toContain(join(m.work, `implementation.local/outputs/wave-${n}.json`))
    expect(text).toContain('{"status":"committed","commit":"<sha>","tasks":[{"id":"P8","status":"done"}],"notes":""}')
    expect(text).toContain('`git add -- apps/web/prisma/schema.prisma apps/web/prisma/migrations/20261203190000_add_coupons/migration.sql`')
    expect(text).toContain('ending `(P9)`, a blank line, then `Spec: specs/coupons/spec.md`')
    expect(text).toContain('Then run waves 2, 3, 4, 5, 6 the same way, in order, without running `local` in between')
  })

  it('lists each suite-wide command once at the final verification, runs them all, and never runs a ciOnly one', async () => {
    const { stages, m } = await build()
    const text = promptOf(stages, 'verification')
    const logDir = join(m.work, 'implementation.local/verify')
    for (const command of ['cd apps/web && pnpm exec vitest run', 'cd apps/web && pnpm test:integration', 'cd apps/web && pnpm typecheck', 'cd apps/web && pnpm lint']) {
      expect(count(text, `- \`${command}\` (`)).toBe(1)
    }
    expect(text).toContain(`- \`cd apps/web && pnpm exec vitest run\` (P3, P4, P9, P12, P13): run it once, in the foreground: \`cd apps/web && pnpm exec vitest run > ${logDir}/apps-web-pnpm-exec-vitest-run.log 2>&1; echo "exit=$?"\``)
    expect(text).toContain('- `cd apps/web && pnpm test:e2e` (P13): aspira.json marks it ciOnly. Do not run it; record it as `not run: CI-only`.')
    expect(text).toContain('aspira.json marks it baselineDiff: a failure on tests the branch base fails too is pre-existing')
    expect(text).not.toContain('deferred to project gate`.')
    expect(text).toContain('"F3"')
  })
})

describe('SCOOP-66-shaped build as a build-feature step (--parent-run)', () => {
  it('leaves the project gate\'s own checks to the gate, runs the rest once, and still never runs the ciOnly one', async () => {
    const { stages } = await build(SCOOP66, { parentRun: true })
    const text = promptOf(stages, 'verification')
    for (const [command, gate] of [['cd apps/web && pnpm exec vitest run', 'pnpm exec vitest run'], ['cd apps/web && pnpm test:integration', 'pnpm test:integration'], ['cd apps/web && pnpm typecheck', 'pnpm typecheck']]) {
      expect(text).toMatch(new RegExp(`- \`${command!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\` \\([^)]*\\): the build-feature project gate runs this exact check next \\(\`${gate}\`\\) and stops the build if it fails`))
    }
    expect(text).toMatch(/- `cd apps\/web && pnpm lint` \(P13\): run it once/)
    expect(text).toContain('`cd apps/web && pnpm test:e2e` (P13): aspira.json marks it ciOnly')
    expect(text).toContain('"action": "project-gate"')
  })

  it('runs a check whose directory differs from the gate\'s, and everything when aspira.json names no gate', async () => {
    const { stages } = await build(SCOOP66, { parentRun: true, aspira: false })
    const text = promptOf(stages, 'verification')
    expect(text).not.toContain('the build-feature project gate runs this exact check')
    expect(text).not.toContain('marks it ciOnly')
    expect(count(text, ': run it once, in the foreground')).toBe(5)
  })
})

describe('every orchestrator prompt keeps what its stage needs', () => {
  it('carries each section it names, the always-on sections, the task discipline and the hard rules, at a fraction of the old size', async () => {
    const { stages } = await build()
    const procedure = await readFile(join(PACKAGE, PROCEDURE), 'utf8')
    const { sections } = procedureSections(procedure)
    for (const stage of stages.filter((s) => s.stage !== 'wave')) {
      const text = stage.prompts[0]!.text
      const named = [...text.matchAll(/^- This stage: (.+) of the Procedure\./gm)][0]![1]!
      for (const heading of named.match(/"## [^"]+"/g)!.map((h) => h.slice(1, -1))) expect(text).toContain(sections.find((s) => s.heading === heading)!.text)
      for (const always of ALWAYS_ON) expect(text).toContain(sections.find((s) => headingMatches(s.heading, always))!.text)
      for (const rule of [DISCIPLINE, 'Never get to green by adding `eslint-disable`', 'Write implementation before its tests', 'Let two workers write the same file']) expect(text).toContain(rule)
      const packet = text.slice(text.indexOf('## Procedure ('), text.indexOf('## Agent instructions ('))
      expect(packet.length).toBeLessThan(procedure.length * 0.7)
    }
    expect(procedureHeading(procedure, 5)).toBe('## 5. Execute')
  })
})

describe('the verification record and a standalone S build', () => {
  it('refuses a progress log without the verification record, then exports ready with it', async () => {
    const m = await makeRepo(SMALL, { aspira: false })
    made.push(m)
    const stages = await drive(run, SMALL, m, { packageDir: PACKAGE })
    const verify = stages.at(-1)!
    // S: a tests task whose only command is the suite gets the same suite on its file; the wave never runs `pnpm test` itself.
    expect(stages[2]!.prompts[0]!.text).toContain('- `pnpm test src/price.test.ts` (P1, P3): `pnpm test` restricted to')
    expect(verify.prompts[0]!.text).toContain('- `pnpm test` (P1, P3, P5): run it once')
    const output = join(m.work, 'implementation.local/outputs/verification.json')
    const step = () => runLocal({ source: m.spec }, { packageDir: PACKAGE, env: KNOWLEDGE_ENV })
    const log = '# Implementation\n\n## What it fixed\n\nScope: cart.\n\n## Dependencies added\n\nNone\n\n## Mid-build notes\n\nNone\n\n## Proposed Slop Repo entries\n\nNone: no bugs were found and fixed\n'
    await writeFile(join(m.work, 'implementation.md'), log)
    const answer = { status: 'done', features: [{ id: 'F1', tasks: ['P3'], tests: ['T1'], passing: true }, { id: 'F2', tasks: ['P4'], tests: ['T2'], passing: true }], deviations: [], blockers: [], assumptions: [], dependenciesAdded: [], notesRewritten: [], slopEntries: [], slopJustification: 'None: no bugs were found and fixed' }
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, JSON.stringify(answer))
    const refused = (await step()) as LocalResult
    if (!refused.pending) throw new Error('expected the verification to be refused')
    expect(refused.tasks[0]!.error).toContain('has no `## Verification record` section; it records each final check: `pnpm test`, `pnpm typecheck`, `pnpm lint`.')
    await writeFile(join(m.work, 'implementation.md'), `${log}\n## Verification record\n\n- \`pnpm test\`: exit 0 (verify/pnpm-test.log)\n- \`pnpm typecheck\`: exit 0\n`)
    await writeFile(output, JSON.stringify(answer))
    const partial = (await step()) as LocalResult
    if (!partial.pending) throw new Error('expected the verification to be refused again')
    expect(partial.tasks[0]!.error).toContain('`## Verification record` does not name `pnpm lint`.')
    await writeFile(join(m.work, 'implementation.md'), `${log}\n## Verification record\n\n- \`pnpm test\`: exit 0 (verify/pnpm-test.log)\n- \`pnpm typecheck\`: exit 0\n- \`pnpm lint\`: exit 0\n`)
    // The retry budget for the stage is spent (two rejections): --finish is not needed, the third answer is read as usual.
    await writeFile(output, JSON.stringify(answer))
    const done = await step()
    expect(done).toMatchObject({ pending: false, status: 'ready' })
  })

  it('a stage copied from an older procedure (no section 5 discipline) still builds', async () => {
    const m = await makeRepo(SMALL, { aspira: false })
    made.push(m)
    const pkg = join(m.dir, 'pkg')
    await mkdir(join(pkg, 'agent/skills/aspira-implementor'), { recursive: true })
    await cp(join(PACKAGE, 'agent/instructions.md'), join(pkg, 'agent/instructions.md'))
    const procedure = (await readFile(join(PACKAGE, PROCEDURE), 'utf8')).replace(/### Discipline for every task[^]*?(?=### Running a wave)/, '')
    await writeFile(join(pkg, PROCEDURE), procedure)
    const stages = await drive(run, SMALL, m, { packageDir: pkg })
    expect(stages.at(-1)!.stage).toBe('verification')
  })
})
