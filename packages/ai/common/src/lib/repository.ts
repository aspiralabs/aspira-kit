import { execFile } from 'node:child_process'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { tool } from 'ai'
import { z } from 'zod'

const run = promisify(execFile)
export function allowedPath(path: string): boolean {
  return !/(?:^|\/)[^/]*\.(?:debate|review|written)[^/]*\//i.test(path) && !/(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|bun\.lockb?|yarn\.lock)$/.test(path) && !path.split('/').some((part) => /^(?:\.env(?:\..*)?|\.git|node_modules|\.eve|\.next|dist|\.output|coverage|vendor|(?:secrets?|credentials?)(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_rsa|id_ed25519)$/i.test(part)) && !/\.(?:pem|key|p12|pfx|lock|avif|webp|svg|png|jpe?g|gif|pdf|woff2?|zip|gz|mp4)$/i.test(path)
}


const MAX_REF_MATCHES = 3
/** Largest line-numbered file body pasted into the packet; larger files are linked. */
const INLINE_LIMIT = 40_000

/** The files a spec's packet selects, in packet order, and the current-producer facts found on the way. */
export function packetSelection(spec: string, files: Map<string, string>): { ordered: string[]; producerFacts: string[] } {
  const refs = [...new Set([...spec.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!).filter((value) => value.length < 160))]
  const exact = new Set<string>()
  const selected = new Set<string>()
  const producers = new Set<string>()
  const producerFacts: string[] = []
  for (const ref of refs) {
    const path = ref.split('?')[0]!
    if (files.has(path)) { exact.add(path); selected.add(path); continue }
    // Only path-like refs and component names name files. A bare word such as
    // `page` or `sort` would suffix-match dozens of files and flood the budget.
    const component = /^[A-Z][A-Za-z0-9]+$/.test(path)
    if (!component && !path.includes('/') && !/\.[a-z]{1,5}$/i.test(path)) continue
    const kebab = path.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
    const matches = [...files.keys()].filter((file) => file.endsWith(`/${path}`) || file.endsWith(`${path}/route.ts`) || (component && (file.endsWith(`/${kebab}.tsx`) || file.endsWith(`/${kebab}.ts`))))
    // An ambiguous ref is skipped; the spec's full paths and the read tools cover it.
    if (matches.length <= MAX_REF_MATCHES) for (const file of matches) selected.add(file)
  }
  // Schema and policy are high-signal context for virtually every data feature.
  for (const file of files.keys()) if (/(?:schema\.prisma|auth\.config\.ts)$/.test(file)) selected.add(file)
  // Include first-hop code dependencies so DTO and fetcher contracts are visible.
  for (const file of [...selected]) {
    for (const match of (files.get(file) ?? '').matchAll(/from ['"](@\/[^'"]+)['"]/g)) {
      const suffix = match[1]!.slice(2)
      for (const candidate of files.keys()) if (candidate.endsWith(`/${suffix}.ts`) || candidate.endsWith(`/${suffix}.tsx`)) selected.add(candidate)
    }
    // Fetch URLs reveal the CURRENT producer, which may differ from the route a
    // spec proposes migrating to. Include it so existing limits are not missed.
    for (const match of (files.get(file) ?? '').matchAll(/\b(?:useFetcher|fetch|apiFetch|request)(?:<[^>\n]+>)?\s*\(\s*['"`]\/((?:api\/)[^'"`?${}\s]+)(?:\?[^'"`]*)?['"`]/g)) {
      for (const candidate of files.keys()) if (candidate.endsWith(`/${match[1]}/route.ts`)) {
        selected.add(candidate)
        producers.add(candidate)
        const bounds = files.get(candidate)!.split('\n').flatMap((line, index) => /\bLIMIT\s+\d+|\btake:\s*\d+|\.slice\(\s*0\s*,\s*\d+/i.test(line) ? [`${candidate}:${index + 1}: ${line.trim().slice(0, 300)}`] : [])
        producerFacts.push(`${file} references /${match[1]} → ${candidate}${bounds.length ? `; observed result bounds:\n${bounds.join('\n')}` : ''}`)
      }
    }
  }
  // Files the spec names by full path come first, then current producers, then
  // schema, policy, imports and looser matches; long docs go last.
  const ordered = new Set([...exact, ...producers, ...[...selected].filter((file) => !file.endsWith('.md')), ...selected])
  return { ordered: [...ordered], producerFacts }
}

/** A reproducible source packet avoids a frontier model spending its budget navigating.
 * Large files are linked rather than inlined and stay available through the read tools. */
export function evidencePacket(spec: string, files: Map<string, string>): string {
  const { ordered, producerFacts } = packetSelection(spec, files)
  // Every selected file is either inlined whole or linked; nothing is cut
  // mid-file. A file too large to inline is listed by path and size, and the
  // agent reads it with read_files/search when it needs it.
  const parts: string[] = []
  const linked: string[] = []
  for (const file of ordered) {
    const lines = files.get(file)!.split('\n')
    const body = lines.map((line, index) => `${index + 1}: ${line}`).join('\n')
    if (body.length <= INLINE_LIMIT) parts.push(`SOURCE ${file} (${lines.length} lines)\n${body}`)
    else linked.push(`- ${file} (${lines.length} lines)`)
  }
  const links = linked.length ? `\n\nLINKED FILES (selected but too large to inline; read them with read_files in line windows, or search):\n${linked.join('\n')}` : ''
  return `Source packet selected from spec references, schemas, auth policy and first-hop imports. It is not exhaustive: read a caller or a path it leaves out when the work needs it, not the files it already holds.\nCURRENT PRODUCER LINKS (literal source observations; check applicability):\n${producerFacts.slice(0, 30).join('\n')}\n\n${parts.join('\n\n')}${links}`
}

/**
 * The packet as an index (path and line count, no content): what later phases get instead of the
 * whole packet, once research has read it. A file listed here was read; open it again only for a
 * line the research facts and touch list do not give.
 */
export function packetIndex(spec: string, files: Map<string, string>): string {
  const { ordered } = packetSelection(spec, files)
  if (!ordered.length) return ''
  const lines = ordered.map((file) => `- ${file} (${files.get(file)!.split('\n').length} lines)`)
  return `SOURCE ALREADY READ (research had every file below in full; its facts and touch list carry what the plan needs from them. Open one again only for a line they do not give):\n${lines.join('\n')}`
}

/** The planner's source budget (NOM-79 speed): the most bytes of source a packet inlines, and the lines kept around each cited line. */
export const SOURCE_BUDGET_BYTES = 60_000
export const SOURCE_WINDOW_LINES = 40
/** A file at most this long is inlined whole; a longer one only in windows around its cited lines (or its head, when nothing cites a line). */
const SOURCE_WHOLE_LINES = 120
const SOURCE_HEAD_LINES = 60

export type SourcePacketOptions = {
  /** The files the change touches (the spec's blast radius, the exploration's touches); empty: the spec's own full-path references. */
  focus?: readonly string[]
  /** Texts whose `path:line` citations pick the windows (exploration facts); the spec's own citations always count. */
  facts?: readonly string[]
  budgetBytes?: number
  window?: number
  /** Only focus files under one of these directories (one explorer's area). */
  within?: readonly string[]
  /** A file at most this many lines is inlined whole (default SOURCE_WHOLE_LINES); a longer one only in windows. */
  wholeLines?: number
  /** The most OTHER CANDIDATE FILES listed by name; the rest are counted. */
  maxOthers?: number
}

/**
 * The source budget a --local phase gets by tier (NOM-79 round 2): XS and S inline only short files whole
 * and ±10- or ±12-line windows around the cited lines of the rest, within 6KB and 9KB; M and L ±30-line
 * windows within 24KB (files over 80 lines in windows), so the prompt file stays under Claude Code's 25k-token Read cap. Cloud runs keep
 * the default budget.
 */
export const LOCAL_SOURCE_BUDGET: Record<'xs' | 's' | 'm' | 'l', Pick<SourcePacketOptions, 'budgetBytes' | 'window' | 'wholeLines' | 'maxOthers'>> = {
  xs: { budgetBytes: 6_000, window: 10, wholeLines: 30, maxOthers: 15 },
  s: { budgetBytes: 9_000, window: 12, wholeLines: 30, maxOthers: 20 },
  m: { budgetBytes: 24_000, window: 30, wholeLines: 80 },
  l: { budgetBytes: 24_000, window: 30, wholeLines: 80 },
}

/** The test files beside a source file: `<stem>.test.*` / `<stem>.spec.*` in its directory or a `__tests__` directory next to it. */
export function directTests(path: string, files: Iterable<string>): string[] {
  const slash = path.lastIndexOf('/')
  const dir = slash < 0 ? '' : path.slice(0, slash)
  const stem = path.slice(slash + 1).replace(/\.[^.]+$/, '').replace(/\.(?:test|spec)$/, '')
  if (/\.(?:test|spec)\.[^.]+$/.test(path)) return []
  const dirs = new Set([dir, dir ? `${dir}/__tests__` : '__tests__', dir.includes('/') ? `${dir.slice(0, dir.lastIndexOf('/'))}/__tests__` : '__tests__'])
  const out: string[] = []
  for (const file of files) {
    const at = file.lastIndexOf('/')
    const name = file.slice(at + 1)
    if (dirs.has(at < 0 ? '' : file.slice(0, at)) && new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(?:test|spec)\\.[cm]?[jt]sx?$`).test(name)) out.push(file)
  }
  return out.sort()
}

/** The 1-based line ranges the texts cite in `file` (`file:12`, `file:12-30`, a suffix of the path counts). */
function citedLines(file: string, texts: readonly string[]): [number, number][] {
  const out: [number, number][] = []
  for (const text of texts) for (const match of text.matchAll(/((?:[\w@.()[\]-]+\/)*[\w@.()[\]-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/g)) {
    const cited = match[1]!.replace(/^\.\//, '')
    if (cited !== file && !file.endsWith(`/${cited}`)) continue
    const start = Number(match[2])
    out.push([start, Math.max(start, Number(match[3] ?? match[2]))])
  }
  return out
}

/** One file as the budgeted packet shows it: whole when short, else line windows around its cited lines, else its head. */
function sourceBlock(file: string, text: string, texts: readonly string[], window: number, whole: number = SOURCE_WHOLE_LINES): string {
  const lines = text.split('\n')
  const numbered = (from: number, to: number) => lines.slice(from - 1, to).map((line, index) => `${from + index}: ${line}`).join('\n')
  if (lines.length <= whole) return `SOURCE ${file} (${lines.length} lines)\n${numbered(1, lines.length)}`
  const cited = citedLines(file, texts)
  const head = Math.min(SOURCE_HEAD_LINES, Math.max(whole, 30))
  if (!cited.length) return `SOURCE ${file} (${lines.length} lines; lines 1-${head} shown, nothing cites a line in it: read the rest with read_files when you need it)\n${numbered(1, head)}`
  const ranges = cited.map(([start, end]) => [Math.max(1, start - window), Math.min(lines.length, end + window)] as [number, number]).sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1])
    else merged.push([...range])
  }
  return `SOURCE ${file} (${lines.length} lines; windows ${merged.map(([a, b]) => `${a}-${b}`).join(', ')} around the cited lines: read the rest with read_files when you need it)\n${merged.map(([a, b]) => numbered(a, b)).join('\n...\n')}`
}

/** The files a budgeted packet is about: the focus that exists (or the spec's full-path references), then their direct tests. */
export function sourceFocus(spec: string, files: Map<string, string>, options: Pick<SourcePacketOptions, 'focus' | 'within'> = {}): string[] {
  const named = (options.focus ?? []).map((path) => path.trim().replace(/^\.\//, '').replace(/[:#].*$/, '')).filter((path) => files.has(path))
  const base = named.length ? named : [...new Set([...spec.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!.split('?')[0]!.replace(/[:#].*$/, '')).filter((path) => files.has(path)))]
  const within = options.within?.length ? options.within.map((dir) => dir.replace(/\/+$/, '')) : null
  const inArea = (path: string) => !within || within.some((dir) => dir === '.' ? !path.includes('/') : path === dir || path.startsWith(`${dir}/`))
  const focus = [...new Set(base)].filter(inArea)
  return [...new Set([...focus, ...focus.flatMap((path) => directTests(path, files.keys()))])]
}

/**
 * The planner's source packet with a budget (NOM-79 speed): only the files the change touches and
 * their direct tests are inlined, short ones whole and long ones in line windows around the lines the
 * spec and the facts cite, up to `budgetBytes` in all. Every other file the selection would have pulled
 * in (schema, auth policy, first-hop imports, producers) is listed by name and size only: the read
 * tools stay available for it. A packet that used to inline twenty whole files, most of them irrelevant
 * to a nav-label change, inlines what the change touches.
 */
export function sourcePacket(spec: string, files: Map<string, string>, options: SourcePacketOptions = {}): string {
  const { ordered, producerFacts } = packetSelection(spec, files)
  const budget = options.budgetBytes ?? SOURCE_BUDGET_BYTES
  const window = options.window ?? SOURCE_WINDOW_LINES
  const texts = [spec, ...(options.facts ?? [])]
  const focus = sourceFocus(spec, files, options)
  const parts: string[] = []
  const overBudget: string[] = []
  let used = 0
  for (const file of focus) {
    const block = sourceBlock(file, files.get(file)!, texts, window, options.wholeLines)
    if (used + block.length > budget) { overBudget.push(`- ${file} (${files.get(file)!.split('\n').length} lines; over the source budget)`); continue }
    parts.push(block)
    used += block.length
  }
  const inlined = new Set(focus)
  const allOthers = ordered.filter((file) => !inlined.has(file)).map((file) => `- ${file} (${files.get(file)!.split('\n').length} lines)`)
  const others = options.maxOthers !== undefined && allOthers.length > options.maxOthers ? [...allOthers.slice(0, options.maxOthers), `- ... and ${allOthers.length - options.maxOthers} more (search for them)`] : allOthers
  const focusNote = focus.length ? `the ${focus.length} file${focus.length === 1 ? '' : 's'} the change touches and their direct tests, whole when ${options.wholeLines === undefined ? 'short' : `at most ${options.wholeLines} lines`} and otherwise in windows of ${window} lines around the cited lines, within ${Math.round(budget / 1000)}KB` : 'no touched file is known yet, so nothing is inlined'
  const relevant = producerFacts.filter((fact) => focus.some((file) => fact.startsWith(`${file} `)))
  return [
    `Source packet (budgeted): ${focusNote}. It is not exhaustive: read a caller or a path it leaves out when the work needs it, with read_files in line windows or search.`,
    ...(relevant.length ? [`CURRENT PRODUCER LINKS (literal source observations; check applicability):\n${relevant.slice(0, 30).join('\n')}`] : []),
    ...parts,
    ...(overBudget.length ? [`TOUCHED FILES OVER THE BUDGET (read them with read_files):\n${overBudget.join('\n')}`] : []),
    ...(others.length ? [`OTHER CANDIDATE FILES (by name only: schema, policy, imports and producers the spec's references reach; open one only when the work needs it):\n${others.join('\n')}`] : []),
  ].join('\n\n')
}

/** The budgeted packet as an index for the phases after research: what it inlined and what it named, no content. */
export function sourcePacketIndex(spec: string, files: Map<string, string>, options: Pick<SourcePacketOptions, 'focus' | 'within'> = {}): string {
  const focus = sourceFocus(spec, files, options)
  const { ordered } = packetSelection(spec, files)
  const all = [...new Set([...focus, ...ordered])]
  if (!all.length) return ''
  const shown = new Set(focus)
  return `SOURCE ALREADY IN RESEARCH'S PACKET (files marked "inlined" were there whole or in line windows around the cited lines, the rest by name; research's facts and touch list carry what the plan needs from them. Open one only for a line they do not give):\n${all.map((file) => `- ${file} (${files.get(file)!.split('\n').length} lines${shown.has(file) ? ', inlined' : ''})`).join('\n')}`
}

/** An area of the repository a spec touches, for one parallel explorer: its directory and the packet files under it. */
export type ExploreArea = { name: string; files: string[] }

/** The directory an area is named by: two segments under packages/ or apps/ (packages/kit), else the first one. */
const areaOf = (file: string): string => {
  const parts = file.split('/')
  if (parts.length > 2 && (parts[0] === 'packages' || parts[0] === 'apps')) return parts.slice(0, parts[1] === 'agents' && parts.length > 3 ? 3 : 2).join('/')
  return parts.length > 1 ? parts[0]! : '.'
}

/**
 * The areas of the packet's files (of the touched files and their tests, when `focus` names any), largest first, at most `max`: the smallest areas are folded into the
 * last one. Fewer than two areas means there is nothing to split, and research reads on its own.
 */
export function exploreAreas(spec: string, files: Map<string, string>, max = 4, focus?: readonly string[]): ExploreArea[] {
  const groups = new Map<string, string[]>()
  // With a known touch list (NOM-79 speed) the explorers split what the change touches, not every file the selection reaches.
  const known = focus?.length ? sourceFocus(spec, files, { focus }) : []
  for (const file of known.length ? known : packetSelection(spec, files).ordered) groups.set(areaOf(file), [...(groups.get(areaOf(file)) ?? []), file])
  const areas = [...groups.entries()].map(([name, list]) => ({ name, files: list })).sort((a, b) => b.files.length - a.files.length || a.name.localeCompare(b.name))
  if (areas.length < 2) return []
  if (areas.length <= max) return areas
  const kept = areas.slice(0, max - 1)
  const rest = areas.slice(max - 1)
  return [...kept, { name: rest.map((area) => area.name).join(', '), files: rest.flatMap((area) => area.files) }]
}

/** The installed Aspira kit configuration the agents' rules point at (constraints.md, the shared
 * tsconfig, eslint and prettier configs). It lives under node_modules, which is otherwise never read. */
export const KIT_CONFIG_DIR = 'node_modules/@aspiralabs/config'

/** Text files of the installed kit configuration, as repository-relative paths, without its own node_modules. */
async function kitConfigPaths(base: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(join(base, dir), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory() && entry.name !== 'node_modules') await walk(path)
      else if (entry.isFile() && /\.(?:md|json|js|mjs|cjs|ts|mts|cts)$/.test(entry.name)) found.push(path)
    }
  }
  await walk(KIT_CONFIG_DIR)
  return found.sort()
}

export async function repository(root: string, signal?: AbortSignal) {
  const base = await realpath(root)
  const listing = await run('git', ['-C', base, 'ls-files', '-z', '-co', '--exclude-standard'], { maxBuffer: 16 * 1024 * 1024, signal })
  const listed = [...new Set(listing.stdout.split('\0').filter(Boolean))]
  // Every tracked or unignored path, including files deliberately not indexed (lockfiles, .npmrc).
  const tracked = new Set(listed)
  const paths = listed.filter((p) => allowedPath(p)).sort()
  const files = new Map<string, string>()
  // Files left out for size: named in every evidence packet so the model reads them directly when
  // the work touches them, never a problem or a reason for an incomplete run (KIT-29).
  const gaps: string[] = []
  let bytes = 0
  for (const path of paths) {
    signal?.throwIfAborted()
    const target = await realpath(resolve(base, path)).catch(() => null)
    if (target === null) continue
    const rel = relative(base, target)
    if (rel.startsWith('..') || isAbsolute(rel) || !allowedPath(rel)) continue
    const info = await stat(target)
    if (!info.isFile()) continue
    if (info.size > 256 * 1024 || bytes + info.size > 40 * 1024 * 1024) { gaps.push(`Not indexed (size budget): ${path}`); continue }
    const text = await readFile(target, 'utf8')
    if (text.includes('\0')) continue
    files.set(path, text)
    bytes += info.size
  }
  // The kit configuration is read-only evidence: never tracked, never a plan target (writablePath excludes node_modules).
  for (const path of await kitConfigPaths(base)) {
    signal?.throwIfAborted()
    const info = await stat(join(base, path))
    if (info.size > 256 * 1024 || bytes + info.size > 40 * 1024 * 1024) { gaps.push(`Not indexed (size budget): ${path}`); continue }
    files.set(path, await readFile(join(base, path), 'utf8'))
    bytes += info.size
  }
  const commit = (await run('git', ['-C', base, 'rev-parse', 'HEAD'], { signal })).stdout.trim()
  const status = (await run('git', ['-C', base, 'status', '--porcelain'], { signal })).stdout.trim()
  const instructions = [...files].filter(([p]) => /(^|\/)(AGENTS|CLAUDE)\.md$/.test(p) || /agent\/constraints\.md$/.test(p)).map(([p, text]) => `SOURCE ${p}\n${text}`).join('\n\n')
  return {
    files, tracked, commit, dirty: status.length > 0, gaps, instructions, packet: (spec: string) => evidencePacket(spec, files), packetIndex: (spec: string) => packetIndex(spec, files), areas: (spec: string, focus?: readonly string[]) => exploreAreas(spec, files, 4, focus),
    sourcePacket: (spec: string, options?: SourcePacketOptions) => sourcePacket(spec, files, options), sourcePacketIndex: (spec: string, options?: Pick<SourcePacketOptions, 'focus' | 'within'>) => sourcePacketIndex(spec, files, options),
    tools: {
      list_files: tool({ description: 'List available snapshot paths matching a substring. Refine when truncated.', inputSchema: z.object({ contains: z.string() }), execute: async ({ contains }) => {
        const matches = [...files.keys()].filter((p) => p.toLowerCase().includes(contains.toLowerCase()))
        return { paths: matches.slice(0, 200), total: matches.length }
      } }),
      read_files: tool({ description: 'Read up to 8 repository files with line numbers. Paths are relative to repo root. No shell or external paths.', inputSchema: z.object({ files: z.array(z.object({ path: z.string(), start: z.number().int().min(1), lines: z.number().int().min(1).max(200) })).max(8) }), execute: async ({ files: requests }) => requests.map(({ path, start, lines }) => {
        const suffixMatches = [...files.keys()].filter((candidate) => candidate.endsWith(`/${path}`))
        const canonical = files.has(path) ? path : suffixMatches.length === 1 ? suffixMatches[0]! : path
        const text = files.get(canonical)
        if (text === undefined) return { path, error: 'Not in readable snapshot', candidates: suffixMatches.slice(0, 10) }
        const all = text.split('\n')
        return { path: canonical, totalLines: all.length, text: all.slice(start - 1, start - 1 + lines).map((line, i) => `${start + i}: ${line}`).join('\n') }
      }) }),
      search: tool({ description: 'Literal case-insensitive repository search, batched up to 16 queries. Returns file:line evidence. Refine path when truncated.', inputSchema: z.object({ queries: z.array(z.string().min(1)).max(16), pathContains: z.string() }), execute: async ({ queries, pathContains }) => queries.map((query) => {
        const hits: string[] = []
        for (const [path, text] of files) {
          if (!path.includes(pathContains)) continue
          text.split('\n').forEach((line, i) => { if (line.toLowerCase().includes(query.toLowerCase())) hits.push(`${path}:${i + 1}: ${line.slice(0, 500)}`) })
        }
        return { query, total: hits.length, hits: hits.slice(0, 80) }
      }) }),
    },
  }
}
