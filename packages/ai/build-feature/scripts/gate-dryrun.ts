// SCOOP-66 dry run of the project gate's reading, no command run: how each result is classified (passed, not run with
// CI-only or an infrastructure reason, pre-existing against the merge-base baseline, or a halt), on SCOOP-66-shaped
// outputs. Run: node --import amaro/strip --experimental-strip-types scripts/gate-dryrun.ts

import { classifyGate, type BaselineResult, type GateResult } from '#build-feature/gate-classify.ts'
import { notRunResult } from '#build-feature/gate.ts'

const VROOM = [' FAIL  test/integration/vroom.test.ts > routes > solves a route', ' FAIL  test/integration/depot.test.ts > depots > loads', 'AssertionError: expected 0 to be 35']
const BASE: BaselineResult = { exitCode: 1, output: VROOM.join('\n'), failures: ['test/integration/vroom.test.ts > routes > solves a route', 'test/integration/depot.test.ts > depots > loads'] }
const check: GateResult = { command: 'pnpm check', exitCode: 0, output: 'ok' }
const integration = (output: string): GateResult => ({ command: 'pnpm test:integration', exitCode: 1, output })

const cases: { name: string; ciOnly?: string[]; baselineDiff?: string[]; results: GateResult[]; baseline?: boolean }[] = [
  { name: 'ciOnly: pnpm test:integration marked ciOnly', ciOnly: ['pnpm test:integration'], results: [check] },
  { name: 'docker unavailable (Cannot connect to the Docker daemon)', results: [check, integration('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?')] },
  { name: 'VROOM down (ECONNREFUSED 127.0.0.1:3000)', results: [check, integration(' FAIL  test/integration/vroom.test.ts > routes\nError: connect ECONNREFUSED 127.0.0.1:3000')] },
  { name: 'baselineDiff, first pass (no baseline yet)', baselineDiff: ['pnpm test:integration'], results: [check, integration(VROOM.join('\n'))] },
  { name: 'baselineDiff, same failures as main', baselineDiff: ['pnpm test:integration'], results: [check, integration(VROOM.join('\n'))], baseline: true },
  { name: 'baselineDiff, a new failure on top of main', baselineDiff: ['pnpm test:integration'], results: [check, integration(`${VROOM.join('\n')}\n FAIL  test/integration/new.test.ts > breaks`)], baseline: true },
  { name: 'mixed: ECONNREFUSED plus an assertion failure', results: [check, integration('Error: connect ECONNREFUSED 127.0.0.1:5432\n FAIL  src/a.test.ts > x\nAssertionError: expected 1 to be 2')] },
  { name: 'genuine failure (KIT-97 strict rule)', results: [{ command: 'pnpm check', exitCode: 2, output: "src/a.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'." }, integration(VROOM.join('\n'))] },
]

const lines = ['SCOOP-66 project gate dry run: classification of SCOOP-66-shaped results (no command run)', '']
for (const entry of cases) {
  const commands = ['pnpm check', 'pnpm test:integration']
  const out = classifyGate({ commands, ciOnly: entry.ciOnly ?? [], baselineDiff: entry.baselineDiff ?? [], results: entry.results, environmentNotRun: notRunResult, baseline: entry.baseline ? new Map([['pnpm test:integration', BASE]]) : null, baseSha: '4f2a9c1e0b7d' })
  const decision = out.failed !== null ? 'HALT' : out.needsBaseline.length > 0 ? 'RUN BASELINE' : out.notRun.length === commands.length ? 'HALT (nothing ran)' : 'CONTINUE'
  lines.push(`- ${entry.name}: ${decision}`)
  for (const item of out.notRun) lines.push(`    not run: ${item.command} (${item.reason})`)
  for (const item of out.preExisting) lines.push(`    pre-existing: ${item.command} (${item.reason})`)
  if (out.needsBaseline.length > 0) lines.push(`    baseline needed on the merge-base for: ${out.needsBaseline.join(', ')}`)
  if (out.failed !== null) lines.push(`    halt: ${out.failed.message}`)
}
console.log(lines.join('\n'))
