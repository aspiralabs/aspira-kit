// SCOOP-66: how a project gate result is read, pure, beside KIT-97's `notRun`. A gate check can end
// five ways: passed; not run because aspira.json marks it `ciOnly` (it never runs locally); not run
// because the environment could not run it (KIT-97's evidence-backed `notRun`, or an infrastructure
// signature this module recognises on its own: a refused localhost connection, no Docker daemon, no
// container runtime); pre-existing, when a `baselineDiff` check fails on exactly tests that also fail
// on the merge-base (the same command, run once per base sha and cached); or failed. KIT-97's strict
// rule holds throughout: an output with a genuine code failure in it is never read as infrastructure,
// a failure the baseline does not share stops the run, and a failure with no test names to compare
// stops the run too (nothing proves it is pre-existing).

/** Why a ciOnly check is recorded as not run. */
export const CI_ONLY_REASON = 'CI-only'

/**
 * What a run with no local infrastructure prints: a refused connection to a service on this machine, no
 * Docker CLI or daemon, testcontainers with no container runtime. SCOOP-66: `pnpm test:integration` failed
 * the same 10 files / 35 tests on main without Docker/VROOM.
 */
export const INFRA_SIGNATURES: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /ECONNREFUSED\s+(?:127\.0\.0\.1|localhost|::1|\[::1\]|0\.0\.0\.0)(?::\d+)?/i, reason: 'a local service refused the connection (ECONNREFUSED on localhost)' },
  { pattern: /\bdocker: command not found|\bdocker: not found|command not found: docker\b/i, reason: 'Docker is not installed (docker: command not found)' },
  { pattern: /Cannot connect to the Docker daemon/i, reason: 'the Docker daemon is not reachable (Cannot connect to the Docker daemon)' },
  { pattern: /Is the docker daemon running\?/i, reason: 'the Docker daemon is not running (Is the docker daemon running?)' },
  { pattern: /Could not find a working container runtime strategy/i, reason: 'testcontainers found no container runtime (Could not find a working container runtime strategy)' },
]

/**
 * A code failure in a test or check output: an assertion, a type error, a thrown error that is not the network's.
 * Any of it beside an infrastructure signature makes the output a failure (mixed), never not run.
 */
const GENUINE_FAILURE =
  /AssertionError|\bexpected\b[^\n]{0,200}\bto (?:be|equal|deep|have|contain|include|match|throw|strictly)|^\s*(?:Expected|Received)(?: value)?:|\berror TS\d{3,5}\b|\bSyntaxError\b|\bReferenceError\b|\bTypeError\b(?!: fetch failed)|\bRangeError\b|Snapshot [^\n]* mismatched|\btoMatchSnapshot\b/im

/** The infrastructure the output shows missing, when it shows nothing else wrong; null otherwise. */
export function infraUnavailable(output: string): string | null {
  const found = INFRA_SIGNATURES.filter((signature) => signature.pattern.test(output))
  if (found.length === 0 || GENUINE_FAILURE.test(output)) return null
  return `infrastructure unavailable: ${found.map((signature) => signature.reason).join('; ')}`
}

/** True when the output carries an infrastructure signature, whatever else it carries. */
export const hasInfraSignature = (output: string): boolean => INFRA_SIGNATURES.some((signature) => signature.pattern.test(output))

const FAILURE_LINES: readonly RegExp[] = [
  // vitest and jest: ` FAIL  src/a.test.ts > suite > case`, `FAIL src/a.test.ts`
  /^\s*FAIL\s+(.+?)\s*$/,
  // vitest's reporter marks: ` × src/a.test.ts > case 12ms`, `✗`, `✕`
  /^\s*[×✗✕]\s+(.+?)\s*$/,
  // pytest: `FAILED tests/test_a.py::test_x - AssertionError: ...`
  /^\s*FAILED\s+(\S+)/,
  // go test: `--- FAIL: TestX (0.00s)`
  /^\s*--- FAIL:\s+(\S+)/,
]

/** One failure name, without the trailing duration or retry count a reporter adds. */
const normalizeFailure = (name: string): string =>
  name
    .replace(/\s+\d+(?:\.\d+)?\s?m?s$/, '')
    .replace(/\s+\(\d+ tests?(?: \| \d+ failed)?\)\s*\d*\s?m?s?$/, '')
    .replace(/\s+\[retry \d+\]$/, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The failing tests and files an output names, each once, in order; `listed` (the session's own list) first. */
export function failuresOf(output: string, listed: readonly string[] = []): string[] {
  const out = new Set<string>(listed.map(normalizeFailure).filter(Boolean))
  for (const line of output.split('\n')) {
    for (const pattern of FAILURE_LINES) {
      const name = line.match(pattern)?.[1]
      if (name !== undefined && normalizeFailure(name) !== '') {
        out.add(normalizeFailure(name))
        break
      }
    }
  }
  return [...out]
}

/** A gate command's result as the session wrote it. */
export type GateResult = { command: string; exitCode: number; output: string; notRun?: string | undefined; failures?: string[] | undefined }

/** The same command run on the merge-base. */
export type BaselineResult = { exitCode: number; output: string; failures: string[] }

/** One check that failed only on tests the base fails too. */
export type PreExisting = { command: string; baseSha: string; failures: string[]; reason: string }

export type GateFailure = { command: string; exitCode: number; output: string; message: string; newFailures?: string[] }

export type GateClassification = {
  notRun: { command: string; reason: string }[]
  preExisting: PreExisting[]
  /** The first failure that stops the run, or null. */
  failed: GateFailure | null
  /** baselineDiff commands that failed and have no baseline yet: the baseline must run before the gate decides. */
  needsBaseline: string[]
}

export type ClassifyInput = {
  /** Every gate command, the ciOnly ones included, in order. */
  commands: readonly string[]
  ciOnly: readonly string[]
  baselineDiff: readonly string[]
  results: readonly GateResult[]
  /** KIT-97: a session-marked notRun with the environment's evidence in its output. */
  environmentNotRun: (result: GateResult) => boolean
  /** The baseline results by command, when the baseline ran (or was cached); null before it. */
  baseline: ReadonlyMap<string, BaselineResult> | null
  baseSha: string | null
}

const shortSha = (sha: string | null): string => (sha ?? 'the base').slice(0, 7)

/**
 * Read every result. In command order: ciOnly is not run (CI-only); exit 0 passes; KIT-97's evidenced notRun
 * and an infrastructure-only output are not run; a baselineDiff command whose failures all fail on the base is
 * pre-existing; anything else failed. Only the first failure is reported; a baselineDiff failure waiting on its
 * baseline is reported in `needsBaseline` unless a failure that no baseline can excuse already stops the run.
 */
export function classifyGate(input: ClassifyInput): GateClassification {
  const notRun: GateClassification['notRun'] = []
  const preExisting: PreExisting[] = []
  const needsBaseline: string[] = []
  let failed: GateFailure | null = null
  for (const command of input.commands) {
    if (input.ciOnly.includes(command)) {
      notRun.push({ command, reason: CI_ONLY_REASON })
      continue
    }
    const result = input.results.find((candidate) => candidate.command === command)
    if (result === undefined || result.exitCode === 0) continue
    if (input.environmentNotRun(result)) {
      notRun.push({ command, reason: result.notRun! })
      continue
    }
    const infra = infraUnavailable(result.output)
    if (infra !== null) {
      notRun.push({ command, reason: infra })
      continue
    }
    if (failed !== null) continue
    const mixed = hasInfraSignature(result.output) ? ' (its output shows missing infrastructure too, but also a failure in the code, so it is not read as not run)' : ''
    if (!input.baselineDiff.includes(command)) {
      failed = { command, exitCode: result.exitCode, output: result.output, message: `the project gate failed: \`${command}\` exited ${result.exitCode}${mixed}, so the run stops before static analysis and the PR` }
      continue
    }
    const base = input.baseline?.get(command)
    if (base === undefined) {
      needsBaseline.push(command)
      continue
    }
    const head = failuresOf(result.output, result.failures)
    if (head.length === 0) {
      failed = { command, exitCode: result.exitCode, output: result.output, message: `the project gate failed: \`${command}\` exited ${result.exitCode} and its output names no failing test to compare with the base (${shortSha(input.baseSha)}), so it cannot be shown pre-existing and the run stops before static analysis and the PR` }
      continue
    }
    const known = new Set(base.exitCode === 0 ? [] : base.failures)
    const fresh = head.filter((name) => !known.has(name))
    if (fresh.length > 0) {
      const named = fresh.slice(0, 10).map((name) => `\`${name}\``).join(', ')
      failed = {
        command,
        exitCode: result.exitCode,
        output: result.output,
        newFailures: fresh,
        message: `the project gate failed: \`${command}\` exited ${result.exitCode} with ${fresh.length} failure${fresh.length === 1 ? '' : 's'} the base (${shortSha(input.baseSha)}) does not have: ${named}${fresh.length > 10 ? ` and ${fresh.length - 10} more` : ''}, so the run stops before static analysis and the PR`,
      }
      continue
    }
    preExisting.push({ command, baseSha: input.baseSha ?? '', failures: head, reason: `pre-existing: the ${head.length} failing test${head.length === 1 ? '' : 's'} also fail${head.length === 1 ? 's' : ''} on the base (${shortSha(input.baseSha)}); no new failure` })
  }
  // A failure no baseline can excuse decides the gate now: do not spend a baseline run on it.
  return { notRun, preExisting, failed, needsBaseline: failed === null ? needsBaseline : [] }
}

/** The key a baseline result is cached under: the command and where it ran, relative to the repository. */
export const baselineKey = (command: string, cwd: string): string => `${cwd}\u0000${command}`
