// The project gate's resolution (KIT-38, KIT-77, SCOOP-66), shared by build-feature's gate step and the
// implementor's verification budget: which checks a change must pass, where each runs, and which aspira.json
// marks ciOnly or baselineDiff. aspira.json `gates` wins; else the gate sentence (or the check commands) of the
// app's AGENTS.md, then the repository's; else the app's package.json scripts check, test and test:integration.
// Moved here from build-feature/src/gate.ts so the implementor (which must not import build-feature) resolves
// exactly the gate build-feature will run, never a copy that drifts.

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

/** The scripts the fallback runs, in this order, when they exist. */
export const FALLBACK_SCRIPTS = ['check', 'test', 'test:integration'] as const

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm'

/** The package manager one directory's lock files name, or null when it has none. */
function packageManagerIn(dir: string): PackageManager | null {
  const has = (name: string) => existsSync(join(dir, name))
  if (has('pnpm-lock.yaml') || has('pnpm-workspace.yaml')) return 'pnpm'
  if (has('yarn.lock')) return 'yarn'
  if (has('bun.lock') || has('bun.lockb')) return 'bun'
  return null
}

/** The package manager a project uses: the first of `dirs` (the app's, then the repository's) with a lock file decides; npm when none has one. */
export function packageManagerOf(dirs: readonly string[]): PackageManager {
  for (const dir of dirs) {
    const manager = packageManagerIn(dir)
    if (manager !== null) return manager
  }
  return 'npm'
}

/** A command as the gate lists it: what to run, where, and where it was named. */
/**
 * The gate: each command and the directory it runs in (KIT-38: a multi-app repository runs each where it belongs); `cwd` is the first one, kept for older readers.
 * `ciOnly` and `baselineDiff` (SCOOP-66) are the commands aspira.json marks so; only a configured gate has any.
 */
export type Gate = { commands: string[]; cwds: string[]; cwd: string; source: string; ciOnly?: string[]; baselineDiff?: string[] }

/**
 * The gates aspira.json lists (KIT-38): `{ cwd, command }` each, cwd relative to the repository and '.' by default.
 * SCOOP-66: `ciOnly: true` never runs the check locally (it is recorded as not run, CI-only); `baselineDiff: true`
 * compares a failing check with the same command on the merge-base and lets through only failures the base shares.
 */
export type ConfiguredGate = { cwd?: string; command: string; ciOnly?: boolean; baselineDiff?: boolean }

/** aspira.json `gates`, validated (SCOOP-66): each entry a command, with an optional cwd and the two flags, never both flags at once. */
export const configuredGateSchema = z
  .object({ cwd: z.string().optional(), command: z.string().min(1), ciOnly: z.boolean().optional(), baselineDiff: z.boolean().optional() })
  .refine((gate) => !(gate.ciOnly === true && gate.baselineDiff === true), { message: 'a gate cannot be both ciOnly and baselineDiff: a CI-only check never runs locally, so there is nothing to compare with the base' })

/** The gate aspira.json configures, when it lists any; it wins over AGENTS.md and the package.json fallback. */
export function configuredGate(repo: string, gates: readonly ConfiguredGate[] | undefined): Gate | null {
  const entries = (gates ?? []).filter((gate) => gate.command.trim() !== '')
  if (entries.length === 0) return null
  const cwds = entries.map((gate) => join(repo, gate.cwd?.trim() || '.'))
  const flagged = (flag: 'ciOnly' | 'baselineDiff') => entries.filter((gate) => gate[flag] === true).map((gate) => gate.command.trim())
  const ciOnly = flagged('ciOnly')
  const baselineDiff = flagged('baselineDiff')
  return { commands: entries.map((gate) => gate.command.trim()), cwds, cwd: cwds[0]!, source: 'aspira.json gates', ...(ciOnly.length > 0 ? { ciOnly } : {}), ...(baselineDiff.length > 0 ? { baselineDiff } : {}) }
}

// ---------------------------------------------------------------------------------------------
// Finding the gate.
// ---------------------------------------------------------------------------------------------

/** Programs a gate command starts with. */
const RUNNERS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'deno', 'make', 'just', 'cargo', 'go', 'uv', 'poetry', 'pytest', 'ruff', 'mypy', 'tsc', 'eslint', 'vitest', 'jest', 'bundle', 'rake', 'rspec', 'python', 'python3'])
/** Words that make a command a check or a test, not an install or a release. */
const GATE_WORDS = /\b(check|checks|test|tests|test:\S+|lint|typecheck|type-check|vet|clippy|tsc|mypy|ruff|pytest|vitest|jest|rspec)\b/
/** Shell syntax a gate command never needs: such a line is not listed. */
const SHELL = /[;&|<>$`\\]/

/**
 * A sentence that names the per-change gate outright ("Shipping to dev needs `pnpm check` and `pnpm test`",
 * "Gate: `pnpm test`"). When the file has one, only its commands run (KIT-77).
 */
const GATE_SENTENCE = /^\W*gate\b[^:`]*:|\b(?:shipping|merging|before (?:a |each |every )?(?:merge|pr|pull request|push|commit))\b[^`]*?\b(?:needs?|requires?)\b/i
/** Words that make a gate sentence about a release, not a change ("Shipping to prod needs ..."): its commands are release-only. */
const RELEASE_WORDS = /\b(?:prod|production|release)\b/i
/** A sentence whose commands run before a release, not per change: they are left out of the gate (KIT-77). */
const RELEASE_ONLY = /\b(?:before (?:a |the |each |every )?(?:prod(?:uction)? )?release|not per change|release[- ]only|prod(?:uction)? only)\b/i
/** A directory of another app in a monorepo (`apps/mobile`), when the sentence names one. */
const APP_DIR = /\b(?:apps|packages|services)\/[\w.-]+/g

const spansIn = (text: string): string[] => [...text.matchAll(/`([^`\n]+)`/g)].map((span) => span[1]!)
const withoutAsides = (sentence: string): string => sentence.replace(/\([^)]*\)/g, '')
const sentencesIn = (prose: string): string[] => prose.split('\n').flatMap((line) => line.split(/(?<=[.!?])\s+/))

/** The candidates that run a check or a test, in order, once each. */
function gateCommandsOf(candidates: readonly string[]): string[] {
  const commands: string[] = []
  for (const raw of candidates) {
    const command = raw.trim().replace(/^\$\s+/, '')
    const program = command.split(/\s+/)[0] ?? ''
    if (!RUNNERS.has(program) || SHELL.test(command) || !GATE_WORDS.test(command.slice(program.length))) continue
    if (!commands.includes(command)) commands.push(command)
  }
  return commands
}

/**
 * The gate commands a markdown file names, in order: the commands of its gate sentence, less the asides
 * in parentheses ("(plus mobile `npm test` when mobile changed)"), when it has one; else inline code and
 * fenced lines that run a check or a test, less those a sentence says run before a release (or ship to
 * prod) or names for another app than `app`. NOM-43 ran `pnpm test:e2e` and the mobile `npm test` in
 * apps/web (KIT-77).
 */
export function gateCommandsIn(markdown: string, app = '.'): string[] {
  const fenced = /```[^\n]*\n([\s\S]*?)```/g
  const prose = markdown.replace(fenced, '')
  const sentences = sentencesIn(prose)
  const gateSentences = sentences.map(withoutAsides).filter((sentence) => GATE_SENTENCE.test(sentence))
  const explicit = gateCommandsOf(gateSentences.filter((sentence) => !RELEASE_WORDS.test(sentence)).flatMap(spansIn))
  if (explicit.length > 0) return explicit
  const ownApp = app.replace(/\/+$/, '')
  const otherApp = (sentence: string) => ownApp !== '.' && [...sentence.matchAll(APP_DIR)].some((dir) => dir[0] !== ownApp)
  const releaseOnly = (sentence: string) => RELEASE_ONLY.test(sentence) || (GATE_SENTENCE.test(sentence) && RELEASE_WORDS.test(sentence))
  const excluded = new Set(gateCommandsOf(sentences.filter((sentence) => releaseOnly(sentence) || otherApp(sentence)).flatMap(spansIn)))
  const candidates: string[] = []
  for (const block of markdown.matchAll(fenced)) candidates.push(...block[1]!.split('\n'))
  candidates.push(...spansIn(prose))
  return gateCommandsOf(candidates).filter((command) => !excluded.has(command))
}

const packageSchema = z.looseObject({ scripts: z.record(z.string(), z.unknown()).optional() })

/** A package.json's scripts that are strings, or null when the text is missing or not a package.json. */
export function scriptsIn(raw: string | null): Record<string, string> | null {
  if (raw === null) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = packageSchema.safeParse(json)
  if (!parsed.success) return null
  return Object.fromEntries(Object.entries(parsed.data.scripts ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/** The app root package.json scripts check, test and test:integration that exist, or null. */
export async function fallbackGate(repo: string, app: string): Promise<Gate | null> {
  const appDir = join(repo, app)
  const scripts = scriptsIn(await readFile(join(appDir, 'package.json'), 'utf8').catch(() => null))
  if (scripts === null) return null
  const present = FALLBACK_SCRIPTS.filter((name) => scripts[name] !== undefined)
  if (present.length === 0) return null
  const manager = packageManagerOf([appDir, repo])
  const commands = present.map((name) => `${manager} run ${name}`)
  return { commands, cwds: commands.map(() => appDir), cwd: appDir, source: `${app === '.' ? '' : `${app}/`}package.json scripts` }
}

/** The package.json script a `<manager> [run] <script>` command runs, or null for any other command. */
function scriptOf(command: string): string | null {
  const words = command.trim().split(/\s+/)
  if (!['pnpm', 'npm', 'yarn', 'bun'].includes(words[0] ?? '')) return null
  const name = words[1] === 'run' ? words[2] : words[1]
  return name === undefined || name.startsWith('-') ? null : name
}

/**
 * Where a command the repository's AGENTS.md names runs: in the app (aspira.json `app`) when it runs a
 * package.json script the app has and the repository root does not, else at the root. NOM-38 ran
 * `pnpm check` at the root of a repo whose scripts live in apps/web, and the gate failed on
 * "Command check not found".
 */
function cwdOf(command: string, repo: string, app: string, appScripts: Record<string, string> | null, rootScripts: Record<string, string> | null): string {
  const script = scriptOf(command)
  if (app === '.' || script === null || appScripts?.[script] === undefined || rootScripts?.[script] !== undefined) return repo
  return join(repo, app)
}

/** The gate aspira.json configures, else the one the project's AGENTS.md names (the app's first, then the repository's), else the fallback, else null. */
export async function findGate(repo: string, app: string, gates?: readonly ConfiguredGate[]): Promise<Gate | null> {
  const configured = configuredGate(repo, gates)
  if (configured !== null) return configured
  const files = [...new Set([join(repo, app, 'AGENTS.md'), join(repo, 'AGENTS.md')])]
  for (const file of files) {
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    const commands = gateCommandsIn(text, app)
    if (commands.length === 0) continue
    if (dirname(file) !== repo) return { commands, cwds: commands.map(() => dirname(file)), cwd: dirname(file), source: file.slice(repo.length + 1) }
    const appScripts = scriptsIn(await readFile(join(repo, app, 'package.json'), 'utf8').catch(() => null))
    const rootScripts = scriptsIn(await readFile(join(repo, 'package.json'), 'utf8').catch(() => null))
    const cwds = commands.map((command) => cwdOf(command, repo, app, appScripts, rootScripts))
    return { commands, cwds, cwd: cwds[0]!, source: file.slice(repo.length + 1) }
  }
  return fallbackGate(repo, app)
}
