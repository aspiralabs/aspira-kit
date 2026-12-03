// Round 2 of the NOM-79 speed work: what a --local phase prompt file leaves out because the Claude Code
// session already has it, and how big a prompt file may be. Every subagent of a session whose working
// directory is the product repository already has the repository's CLAUDE.md (and every file it imports
// with `@path`, AGENTS.md included) in its context, so a prompt that embeds it again pays for it twice on
// every turn. A prompt file over Claude Code's Read cap (25k tokens) is read in two calls, or truncated.
// Pure helpers; the --local runners decide where they apply. API (cloud) runs are not touched.

import { realpathSync } from 'node:fs'
import { isAbsolute, posix, relative } from 'node:path'
import type { SizeTier } from './size-tier.ts'

/** The instruction files the repository snapshot inlines (repository.ts's `instructions`). */
export const INSTRUCTION_FILE = /(^|\/)(AGENTS|CLAUDE)\.md$|agent\/constraints\.md$/

/** The session's working directory: the launcher exports it before it changes into the agent folder; else this process's own. */
export const sessionCwd = (env: Record<string, string | undefined> = process.env): string => env.ASPIRA_SESSION_CWD || process.cwd()

const real = (path: string): string | null => {
  try { return realpathSync(path) } catch { return null }
}

/**
 * The repository instruction files Claude Code loads into every subagent on its own: a CLAUDE.md in the
 * session's working directory or in a directory above it, inside the repository, and every file such a
 * CLAUDE.md imports with `@path` (recursively), when that file is in the snapshot. Empty when the
 * session's working directory is outside the repository: then nothing is known to be loaded.
 */
export function autoLoadedInstructions(files: { has: (path: string) => boolean; get: (path: string) => string | undefined }, repoRoot: string, cwd: string = sessionCwd()): Set<string> {
  const root = real(repoRoot)
  const here = real(cwd)
  const loaded = new Set<string>()
  if (root === null || here === null) return loaded
  const inside = relative(root, here)
  if (inside.startsWith('..') || isAbsolute(inside)) return loaded
  const parts = inside ? inside.split(/[\\/]/) : []
  const add = (path: string, depth: number) => {
    if (loaded.has(path) || !files.has(path) || depth > 5) return
    loaded.add(path)
    const dir = posix.dirname(path)
    for (const match of (files.get(path) ?? '').matchAll(/(?:^|\s)@([^\s`'"()<>]+)/g)) {
      const target = posix.normalize(posix.join(dir === '.' ? '' : dir, match[1]!.replace(/^\.\//, '')))
      if (!target.startsWith('..')) add(target, depth + 1)
    }
  }
  for (let depth = 0; depth <= parts.length; depth++) add(posix.join(...parts.slice(0, depth), 'CLAUDE.md'), 0)
  return loaded
}

/** The `SOURCE <path>\n<text>` blocks of the instruction files, as repository.ts joins them. */
export const instructionBlocks = (files: Iterable<[string, string]>): [string, string][] => [...files].filter(([path]) => INSTRUCTION_FILE.test(path))

/**
 * The repository instructions a --local phase prompt carries: every instruction file the session does
 * not already load, inline as before, and one line naming the ones it does. `filter` (XS/S when nothing
 * is known to be loaded): each kept file's `## Gotchas` keeps only the bullets that mention the given terms.
 */
export function sessionInstructions(files: Map<string, string>, loaded: ReadonlySet<string>, filter?: readonly string[]): string {
  const blocks = instructionBlocks(files)
  const skipped = blocks.filter(([path]) => loaded.has(path)).map(([path]) => path)
  const kept = blocks.filter(([path]) => !loaded.has(path)).map(([path, text]) => `SOURCE ${path}\n${filter ? filterGotchas(text, filter) : text}`)
  const pointer = skipped.length ? [`ALREADY IN YOUR CONTEXT: ${skipped.join(', ')} (Claude Code loads ${skipped.length === 1 ? 'it' : 'them'} into every subagent whose working directory is this repository, so ${skipped.length === 1 ? 'it is' : 'they are'} not repeated here; follow ${skipped.length === 1 ? 'it' : 'them'} as the repository instructions).`] : []
  return [...pointer, ...kept].join('\n\n')
}

/** Generic path segments that would match half the Gotchas. */
const GENERIC = new Set(['apps', 'app', 'src', 'lib', 'libs', 'components', 'packages', 'test', 'tests', 'index', 'web', 'api', 'ui', 'utils', 'docs', 'scripts', 'main', 'tsx', 'jsx', 'swift', 'json'])

/** The words a touched path is known by: the path, its file name, its stem and its directory segments (generic ones left out). */
export function pathTerms(paths: readonly string[]): string[] {
  const out = new Set<string>()
  for (const path of paths) {
    out.add(path)
    const segments = path.split('/')
    const name = segments.at(-1) ?? ''
    out.add(name)
    const stem = name.replace(/\.[^.]+$/, '').replace(/\.(?:test|spec)$/, '')
    for (const word of [stem, ...segments.slice(0, -1)]) if (word.length >= 4 && !GENERIC.has(word.toLowerCase())) out.add(word)
  }
  return [...out].filter((term) => term.length >= 3)
}

/**
 * The instruction file with its `## Gotchas` section cut to the bullets that mention one of `terms`
 * (case-insensitive): a touched path, a path segment, a spec term. Every other section stays whole; the
 * cut is named, so the subagent knows the full file is there to open.
 */
export function filterGotchas(text: string, terms: readonly string[]): string {
  const at = text.search(/^## Gotchas[ \t]*$/m)
  if (at < 0) return text
  const rest = text.slice(at)
  const body = rest.indexOf('\n') + 1
  const found = body > 0 ? rest.slice(body).search(/^#{1,2} /m) : -1
  const next = found < 0 ? -1 : body + found
  const section = next < 0 ? rest : rest.slice(0, next)
  const after = next < 0 ? '' : rest.slice(next)
  const lines = section.split('\n')
  const bullets: string[][] = []
  const head: string[] = []
  for (const line of lines.slice(1)) {
    if (/^[-*] /.test(line)) bullets.push([line])
    else if (bullets.length && (/^\s+\S/.test(line) || line === '')) bullets.at(-1)!.push(line)
    else if (!bullets.length) head.push(line)
    else bullets.push([line])
  }
  const wanted = terms.map((term) => term.toLowerCase()).filter(Boolean)
  const kept = bullets.filter((bullet) => /^[-*] /.test(bullet[0]!) && wanted.some((term) => bullet.join('\n').toLowerCase().includes(term)))
  const dropped = bullets.filter((bullet) => /^[-*] /.test(bullet[0]!)).length - kept.length
  const note = dropped ? `(${dropped} gotcha${dropped === 1 ? '' : 's'} that mention none of the touched paths or spec terms left out; the full file is in the repository.)` : ''
  return `${text.slice(0, at)}${[lines[0], ...head, ...kept.flat(), ...(note ? [note, ''] : [])].join('\n').replace(/\n{3,}/g, '\n\n')}${after}`
}

/**
 * An idea's `### Terms` glossary with only the entries `reference` uses: an entry (`- **Term**: ...` and
 * the lines under it up to the next entry) whose term appears nowhere in the reference text is left out.
 */
export function pruneTerms(idea: string, reference: string): string {
  const match = idea.match(/^### Terms[ \t]*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/m)
  if (!match) return idea
  const body = match[1]!
  const entries = body.split(/\n(?=- \*\*)/)
  const lower = reference.toLowerCase()
  const kept = entries.filter((entry) => {
    const term = entry.match(/^- \*\*([^*]+)\*\*/)?.[1]
    return term === undefined || lower.includes(term.trim().toLowerCase())
  })
  if (kept.length === entries.length) return idea
  const start = match.index! + match[0].length - body.length
  return `${idea.slice(0, start)}${kept.join('\n').replace(/\s*$/, '\n\n')}${idea.slice(start + body.length)}`
}

/** Roughly how many tokens a prompt file is: the NOM-79 profile measured 2.3-2.6 bytes per token on these files, so this errs high. */
export const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text, 'utf8') / 2.3)

/** Claude Code's Read cap, in tokens: a file over it is truncated or needs a second Read. */
export const READ_CAP_TOKENS = 25_000
/** What a --local phase prompt file aims at, by tier: small changes well under the cap, M/L under it with margin. */
export const PROMPT_TARGET_TOKENS: Record<SizeTier, number> = { xs: 12_000, s: 12_000, m: 20_000, l: 20_000 }
/** The S planner's one research-plan prompt carries two phases' instructions over one copy of the evidence: the M/L target, one Read. */
export const COMBINED_PROMPT_TARGET_TOKENS = 20_000
/** The most one prompt file holds before the rest goes to a continuation file: under the Read cap with margin. */
export const PROMPT_PART_TOKENS = 21_000

/**
 * The prompt split into files each one Read can take whole: the text as is when it fits, else parts cut
 * at line boundaries, each ending with the name of the next. `name(i)` gives part i's path (i >= 2).
 */
export function promptParts(text: string, name: (part: number) => string, limit: number = PROMPT_PART_TOKENS): string[] {
  if (estimateTokens(text) <= limit) return [text]
  const lines = text.split('\n')
  const parts: string[] = []
  let current: string[] = []
  let size = 0
  const room = limit - 200
  for (const line of lines) {
    const cost = estimateTokens(`${line}\n`)
    if (current.length && size + cost > room) { parts.push(current.join('\n')); current = []; size = 0 }
    current.push(line)
    size += cost
  }
  if (current.length) parts.push(current.join('\n'))
  return parts.map((part, index) => (index < parts.length - 1 ? `${part}\n\n(Continued in ${name(index + 2)}: Read it next, in one Read call.)\n` : part))
}

/** The message a stage task's subagent is launched with: one Read per prompt file, the output written with the Write tool. */
export function agentMessage(prompt: string, output: string, parts: readonly string[] = []): string {
  const files = [prompt, ...parts]
  const read = files.length === 1 ? `Read ${prompt} with the Read tool in one call (not cat or another Bash command; it fits in one Read)` : `Read ${files.join(', then ')} with the Read tool, one call each (not cat or another Bash command)`
  return `${read} and follow it exactly. Write your JSON result to ${output} with the Write tool. Reply with one line.`
}
