// SCOOP-66: the project gate's reading of each result, pure. ciOnly is not run (CI-only); an output that shows only
// missing local infrastructure (ECONNREFUSED on localhost, no Docker, no container runtime) is not run; a baselineDiff
// check whose failures all fail on the base too is pre-existing; a new failure, a mixed infra + code failure and a
// failure with no test names to compare still stop the run (KIT-97's strict rule).

import { describe, expect, it } from 'vitest'
import { CI_ONLY_REASON, classifyGate, failuresOf, hasInfraSignature, infraUnavailable, type ClassifyInput, type GateResult } from '#build-feature/gate-classify.ts'
import { configuredGate, configuredGateSchema, gateSummaryLines, notRunResult } from '#build-feature/gate.ts'

const ECONNREFUSED = [' FAIL  test/integration/vroom.test.ts > routes > solves a route', 'Error: connect ECONNREFUSED 127.0.0.1:3000', ' ❯ TCPConnectWrap.afterConnect [as oncomplete] node:net:1611:16', ' Test Files  10 failed | 4 passed (14)'].join('\n')
const DOCKER = 'docker: command not found\nError: Process completed with exit code 127.'
const DAEMON = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
const TESTCONTAINERS = 'Error: Could not find a working container runtime strategy\n    at getContainerRuntimeClient (node_modules/testcontainers/build/container-runtime/clients/client.js:62:11)'
const ASSERTION = ' FAIL  src/route.test.ts > route > keeps the order\nAssertionError: expected [ 2, 1 ] to deeply equal [ 1, 2 ]'

const input = (results: GateResult[], over: Partial<ClassifyInput> = {}): ClassifyInput => ({
  commands: results.map((result) => result.command),
  ciOnly: [],
  baselineDiff: [],
  results,
  environmentNotRun: notRunResult,
  baseline: null,
  baseSha: 'abcdef1234567890',
  ...over,
})

describe('infraUnavailable: what a run with no local infrastructure prints', () => {
  it.each([
    ['ECONNREFUSED to localhost', ECONNREFUSED, 'ECONNREFUSED on localhost'],
    ['ECONNREFUSED to ::1', 'connect ECONNREFUSED ::1:5432', 'ECONNREFUSED on localhost'],
    ['docker: command not found', DOCKER, 'docker: command not found'],
    ['Cannot connect to the Docker daemon', DAEMON, 'Cannot connect to the Docker daemon'],
    ['Is the docker daemon running?', 'error during connect: Is the docker daemon running?', 'Is the docker daemon running?'],
    ['testcontainers with no runtime', TESTCONTAINERS, 'Could not find a working container runtime strategy'],
  ])('recognises %s', (_name, output, reason) => {
    expect(infraUnavailable(output)).toContain(reason)
  })

  it('does not read a refused connection to another host as local infrastructure', () => {
    expect({ remote: infraUnavailable('connect ECONNREFUSED 10.1.2.3:443'), signature: hasInfraSignature('connect ECONNREFUSED 10.1.2.3:443') }).toEqual({ remote: null, signature: false })
  })

  it('never reads an output with a code failure in it as infrastructure (mixed)', () => {
    expect({ mixed: infraUnavailable(`${ECONNREFUSED}\n${ASSERTION}`), ts: infraUnavailable(`${DAEMON}\nsrc/a.ts(1,1): error TS2322: Type 'string' is not assignable`), signature: hasInfraSignature(`${ECONNREFUSED}\n${ASSERTION}`) }).toEqual({ mixed: null, ts: null, signature: true })
  })

  it('reads a fetch failed by a refused localhost connection as infrastructure, not a TypeError in the code', () => {
    expect(infraUnavailable('TypeError: fetch failed\n  cause: Error: connect ECONNREFUSED 127.0.0.1:8080')).toContain('ECONNREFUSED')
  })
})

describe('failuresOf: the failing tests and files an output names', () => {
  it('reads vitest, jest, pytest and go reporters, without durations, once each', () => {
    const output = [' FAIL  src/a.test.ts > suite > case one', ' × src/b.test.ts > case two 12ms', '✕ renders the list (5 ms)', 'FAIL src/c.test.js', 'FAILED tests/test_d.py::test_x - AssertionError: boom', '--- FAIL: TestRoute (0.01s)', ' FAIL  src/a.test.ts > suite > case one', ' ✓ src/ok.test.ts > passes 3ms'].join('\n')
    expect(failuresOf(output)).toEqual(['src/a.test.ts > suite > case one', 'src/b.test.ts > case two', 'renders the list (5 ms)', 'src/c.test.js', 'tests/test_d.py::test_x', 'TestRoute'])
  })

  it('takes the session\'s own list first and adds what the output names', () => {
    expect(failuresOf(' FAIL  src/x.test.ts > b', ['src/x.test.ts > a  '])).toEqual(['src/x.test.ts > a', 'src/x.test.ts > b'])
  })
})

describe('classifyGate: each result read as passed, not run, pre-existing or failed', () => {
  it('records a ciOnly check as not run (CI-only) without a result for it', () => {
    const out = classifyGate(input([{ command: 'pnpm check', exitCode: 0, output: 'ok' }], { commands: ['pnpm check', 'pnpm test:integration'], ciOnly: ['pnpm test:integration'] }))
    expect(out).toEqual({ notRun: [{ command: 'pnpm test:integration', reason: CI_ONLY_REASON }], preExisting: [], failed: null, needsBaseline: [] })
  })

  it('records a Docker-unavailable failure as not run, with the reason, and goes on', () => {
    const out = classifyGate(input([{ command: 'pnpm check', exitCode: 0, output: 'ok' }, { command: 'pnpm test:integration', exitCode: 1, output: DAEMON }]))
    expect({ notRun: out.notRun.map((entry) => entry.command), reason: out.notRun[0]?.reason.startsWith('infrastructure unavailable: the Docker daemon'), failed: out.failed }).toEqual({ notRun: ['pnpm test:integration'], reason: true, failed: null })
  })

  it('stops on a mixed infrastructure + code failure and says why it is not read as not run', () => {
    const out = classifyGate(input([{ command: 'pnpm test:integration', exitCode: 1, output: `${ECONNREFUSED}\n${ASSERTION}` }]))
    expect({ notRun: out.notRun, failed: out.failed?.command, mixed: out.failed?.message.includes('also a failure in the code') }).toEqual({ notRun: [], failed: 'pnpm test:integration', mixed: true })
  })

  it('asks for the baseline when a baselineDiff check fails and none is known', () => {
    const out = classifyGate(input([{ command: 'pnpm test:integration', exitCode: 1, output: ASSERTION }], { baselineDiff: ['pnpm test:integration'] }))
    expect(out).toEqual({ notRun: [], preExisting: [], failed: null, needsBaseline: ['pnpm test:integration'] })
  })

  it('reads failures identical to the baseline as pre-existing', () => {
    const base = new Map([['pnpm test:integration', { exitCode: 1, output: ASSERTION, failures: ['src/route.test.ts > route > keeps the order'] }]])
    const out = classifyGate(input([{ command: 'pnpm test:integration', exitCode: 1, output: ASSERTION }], { baselineDiff: ['pnpm test:integration'], baseline: base }))
    expect({ failed: out.failed, preExisting: out.preExisting.map((entry) => [entry.command, entry.failures.length, entry.baseSha.slice(0, 7)]), reason: out.preExisting[0]?.reason }).toEqual({
      failed: null,
      preExisting: [['pnpm test:integration', 1, 'abcdef1']],
      reason: 'pre-existing: the 1 failing test also fails on the base (abcdef1); no new failure',
    })
  })

  it('stops on a new failure on top of the baseline, naming it', () => {
    const base = new Map([['pnpm test:integration', { exitCode: 1, output: '', failures: ['src/route.test.ts > route > keeps the order'] }]])
    const out = classifyGate(input([{ command: 'pnpm test:integration', exitCode: 1, output: `${ASSERTION}\n FAIL  src/new.test.ts > breaks` }], { baselineDiff: ['pnpm test:integration'], baseline: base }))
    expect({ failed: out.failed?.newFailures, names: out.failed?.message.includes('`src/new.test.ts > breaks`'), preExisting: out.preExisting }).toEqual({ failed: ['src/new.test.ts > breaks'], names: true, preExisting: [] })
  })

  it('stops when the base passes: every failure is new', () => {
    const base = new Map([['pnpm test', { exitCode: 0, output: 'ok', failures: [] }]])
    const out = classifyGate(input([{ command: 'pnpm test', exitCode: 1, output: ASSERTION }], { baselineDiff: ['pnpm test'], baseline: base }))
    expect(out.failed?.newFailures).toEqual(['src/route.test.ts > route > keeps the order'])
  })

  it('stops when the failing output names no test to compare: nothing shows it pre-existing', () => {
    const base = new Map([['pnpm test', { exitCode: 1, output: 'boom', failures: ['x'] }]])
    const out = classifyGate(input([{ command: 'pnpm test', exitCode: 1, output: 'Segmentation fault' }], { baselineDiff: ['pnpm test'], baseline: base }))
    expect(out.failed?.message).toContain('names no failing test to compare with the base')
  })

  it('does not spend a baseline run when a check without baselineDiff already failed', () => {
    const out = classifyGate(input([{ command: 'pnpm test', exitCode: 1, output: ASSERTION }, { command: 'pnpm check', exitCode: 2, output: 'error TS2322' }], { baselineDiff: ['pnpm test'] }))
    expect({ failed: out.failed?.command, needsBaseline: out.needsBaseline }).toEqual({ failed: 'pnpm check', needsBaseline: [] })
  })

  it('keeps KIT-97: a session notRun without the environment\'s evidence stays a failure', () => {
    const out = classifyGate(input([{ command: 'pnpm typecheck', exitCode: 1, output: 'src/a.ts(1,1): error TS2322', notRun: 'it failed here' }]))
    expect(out.failed?.command).toBe('pnpm typecheck')
  })
})

describe('aspira.json gates: ciOnly and baselineDiff', () => {
  it('reads both flags into the configured gate', () => {
    const gate = configuredGate('/repo', [{ command: 'pnpm check' }, { command: 'pnpm test:integration', cwd: 'apps/web', baselineDiff: true }, { command: 'pnpm test:e2e', ciOnly: true }])
    expect({ ciOnly: gate?.ciOnly, baselineDiff: gate?.baselineDiff, commands: gate?.commands }).toEqual({ ciOnly: ['pnpm test:e2e'], baselineDiff: ['pnpm test:integration'], commands: ['pnpm check', 'pnpm test:integration', 'pnpm test:e2e'] })
  })

  it('refuses a gate that is both ciOnly and baselineDiff, and a flag that is not a boolean', () => {
    const both = configuredGateSchema.safeParse({ command: 'pnpm test', ciOnly: true, baselineDiff: true })
    const text = configuredGateSchema.safeParse({ command: 'pnpm test', ciOnly: 'yes' })
    expect({ both: both.success, message: both.error?.issues[0]?.message.includes('both ciOnly and baselineDiff'), text: text.success }).toEqual({ both: false, message: true, text: false })
  })
})

describe('gateSummaryLines: CI-only, not run and pre-existing in the Build Summary', () => {
  it('names each, and the repeat and pre-existing lines', () => {
    const lines = gateSummaryLines({
      phases: {
        gate: {
          key: 'k',
          status: 'passed',
          source: 'aspira.json gates',
          commands: ['pnpm check', 'pnpm test:e2e', 'pnpm test:docker', 'pnpm test:integration'],
          results: [
            { command: 'pnpm check', exitCode: 0, output: 'ok' },
            { command: 'pnpm test:docker', exitCode: 1, output: DAEMON },
            { command: 'pnpm test:integration', exitCode: 1, output: ASSERTION },
          ],
          dirtyBefore: [],
          notRun: [{ command: 'pnpm test:e2e', reason: CI_ONLY_REASON }, { command: 'pnpm test:docker', reason: 'infrastructure unavailable: the Docker daemon is not reachable' }],
          preExisting: [{ command: 'pnpm test:integration', baseSha: 'abcdef1234', failures: ['a'], reason: 'pre-existing: the 1 failing test also fails on the base (abcdef1); no new failure' }],
        },
      },
    })
    expect(lines).toEqual([
      'Project gate (aspira.json gates): passed, 2 not run, 1 pre-existing.',
      '- `pnpm check`: exit 0',
      '- `pnpm test:e2e`: not run (CI-only); it runs in CI',
      '- `pnpm test:docker`: not run (infrastructure unavailable: the Docker daemon is not reachable); repeat in a complete checkout',
      '- `pnpm test:integration`: exit 1, pre-existing: the 1 failing test also fails on the base (abcdef1); no new failure',
      'Project gate: `pnpm test:docker` could not run in this environment (not run); repeat it in a complete checkout before merging.',
      'Project gate: `pnpm test:integration` failed only on tests that also fail on the base (abcdef1), so it was recorded as pre-existing; fix them on main.',
    ])
  })
})
