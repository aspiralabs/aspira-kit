// --local: the pr-debator loop with a Claude Code session as every seat. Each call makes no
// model call. It replays the loop from the start over the outputs already in the work
// directory: a turn whose output validates is fed back in, and the first stage with a
// turn missing (or invalid) is returned as tasks, each with its exact agent prompt written
// to a file. The session runs those as subagents and calls again. Once every stage is done
// the review is exported in the agent's layout and, for a GitHub PR, posted.

import { extendFilesFor } from '@aspiralabs/ai/common/lib/aspira-config'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { RESEARCH_RULE, sessionResearchTools } from '@aspiralabs/ai/common/lib/research-rule'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { INDEX_FILE, KNOWLEDGE_ENV, KNOWLEDGE_PATH, MAX_DEPTH, MAX_PAGES, REQUIRED_ENV, REQUIRED_FILE, pageIdFrom, parseRequired } from '@aspiralabs/ai/common/lib/knowledge'
import { type SessionModel } from '@aspiralabs/ai/common/lib/session-model'
import { taskModel, type Effort } from '@aspiralabs/ai/common/lib/model-config'
import { folderRootOf, parseProvenance, verifyKnowledgeDir } from '@aspiralabs/ai/common/lib/knowledge-snapshot'
import { walkKnowledge, writeKnowledgeFolder } from '@aspiralabs/ai/common/lib/knowledge-walk'
import { notionToken, tokenRoots } from '@aspiralabs/ai/common/lib/notion-token'
import { KnowledgePrerequisiteError } from '@aspiralabs/ai/common/lib/ticket-driver'
import { mapBriefForRun, type HiddenNote, type MapStatus } from '@aspiralabs/ai/common/lib/codebase-map-run'
import { useCodebaseMap } from '@aspiralabs/ai/map-codebase'
import { z } from 'zod'
import { changedFromPatch, outsideBlastRadius, parseBlastRadius, withBlastRadiusFinding, type BlastCheck } from './blast-radius.ts'
import { maxSeatCalls } from './call-cap.ts'
import { SESSION_ROUTING, routeOf } from './models.ts'
import { seatsLine, selectSeats, type SeatSelection } from './seats.ts'
import { SIZE_TIERS, type SizeTier } from '@aspiralabs/ai/common/lib/size-tier'
import { appendRunNotes, sortFindingsMarkdown } from './findings.ts'
import { countsFromFindings, reviewCommentBody, upsertReviewComment, type GithubPr } from './github-comment.ts'
import {
  cloneHead,
  defaultGithubToken,
  extractCommit,
  fetchPrDiff,
  fetchPrMeta,
  localDiff,
  localMeta,
  resolveLocalBranch,
  type Fetch,
  type RawDiff,
} from './local-source.ts'
import { buildPacket, rulesDigest, type PacketStats } from './packet.ts'
import { REVIEW_DIR, REVIEW_SUBDIR, ignoreRule, needsIgnoreRule, parsePrSource, ticketFolder, patchStats, renderPrMeta, splitChanged, truncatePatch, type PrMeta } from './pr.ts'
import { planStep, type DonePlan, type PlanTask, type Stage } from './plan.ts'
import {
  DEFAULT_MAX_ROUNDS,
  DISPLAY_NAME,
  FILES,
  MAX_ROUNDS_LIMIT,
  fullPrompt,
  OUTPUT_SCHEMAS,
  OUTPUT_VALIDATORS,
  SANDBOX_PATHS,
  rehome,
  roundFilesInOrder,
  slugify,
  totalFindings,
  workspacePaths,
  type Counts,
  type OutputKind,
  SEATS,
  type PrContext,
  type Reviewer,
  type Seat,
  type Verdict,
} from './review.ts'
import { headShaFromFindings, packetStatsSchema, reviewTargetSchema, stampReviewed, type ReviewTarget } from './target.ts'
import { callsPerRound, renderCallsPerRound } from './usage.ts'

export { planStep, type DonePlan, type PendingPlan, type PlanCall, type PlanInput, type PlanTask, type Stage } from './plan.ts'

// ---------------------------------------------------------------------------------------------
// The step driver: files in, files out.

/** What one `local` call is asked to do. */
export type LocalInput = {
  /** A GitHub PR (URL or owner/name#N) or a local repository path. */
  source: string
  /** Local only: the branch to review. Default: the checked-out branch. */
  branch?: string
  /** Local only: what to compare against. Default: main, then load-pr's fallbacks. */
  base?: string
  /** Round cap. Default DEFAULT_MAX_ROUNDS; fixed by the first call of a run. */
  maxRounds?: number
  /** Export directory. Default: <repo>/.work/<ticket>/pr-review/ or reviews/<date>-<slug>/ in this package. */
  output?: string
  /** Do not post the review to the PR. */
  noComment?: boolean
  /** Export what exists now, with the missing turns recorded. */
  finish?: boolean
  /** The engineering guidelines folder. Default: <work>/knowledge, where load-knowledge's /workspace/knowledge maps. */
  knowledge?: string
  /** Re-review: the directory of the previous review, whose findings.md names the head it was of. */
  since?: string
  /** The budget in USD. Recorded only: a --local review has no itemized cost to stop at. */
  maxCost?: number
  /** The session's own checkout (--repo): the one tree a GitHub review may brief from, when it is clean at the PR head. */
  sessionRepo?: string
  /** The ticket's working folder, where the Blast radius check finds the spec. */
  ticketDir?: string
  /** SCOOP-66: --size, the size tier the seats scale with (never below m on a risky diff). */
  size?: SizeTier
  /** SCOOP-66: --full-review, all six seats whatever the tier. */
  fullReview?: boolean
}

/** The seats a review runs, as the stage and the export report them (SCOOP-66). */
export type SeatReport = { tier: SizeTier; tierFrom: SeatSelection['tierFrom']; seats: Reviewer[]; cap: number; reasons: string[]; routing: typeof SESSION_ROUTING }

/** Seams for tests: GitHub, the token, the clone remote, where reviews/ lives and where the agent's sources are. */
export type LocalDeps = {
  fetch?: Fetch
  githubToken?: () => Promise<string | undefined>
  cloneUrl?: (owner: string, name: string) => string
  packageDir?: string
  /** The pr-reviewer package whose agent/ files and env files are read. Default: this package. */
  agentDir?: string
  /** The process environment, for the knowledge configuration and the call cap. Default: process.env. */
  env?: Record<string, string | undefined>
  now?: () => Date
  /** The knowledge walk's own API base (it reuses `fetch` above), for tests only; a real run hits Notion's API. */
  api?: string
}

/** A task as printed for the session: the prompt and output are file paths. */
/** `model` (KIT-48): the session model the task runs on, from the seat's own model map. */
export type LocalTask = { id: string; agent: Reviewer; prompt: string; output: string; schema: string; model: SessionModel; effort?: Effort; error?: string; retry?: boolean }

/** The comment outcome, as comment-on-pr reports it. */
export type CommentResult = { posted: true; action: 'created' | 'updated'; url: string } | { posted: false; reason: string }

/** A stage for the session to run. */
export type LocalPending = {
  pending: true
  status: 'pending'
  stage: Stage
  round: number
  maxRounds: number
  workDir: string
  /** The agent's orchestrator instructions, which the session follows as the orchestrator. */
  orchestrator: string
  /** What is being reviewed, and the previous head for a re-review. */
  target: ReviewTarget
  /** The packet every prompt starts with: its size and what it holds. */
  packet: PacketStats
  /** SCOOP-66: the tier, the seats it runs and why, and the model routing. */
  seats: SeatReport
  tasks: LocalTask[]
}

/** The exported review. */
export type LocalDone = {
  pending: false
  /** One of the five shared run statuses (F1): a --local review only ever ends ready or incomplete. */
  status: 'ready' | 'incomplete'
  /** pr-reviewer has no sub-case of either status: always null. */
  reasonCode: null
  label: string
  branch: string
  target: ReviewTarget
  packet: PacketStats
  verdict: Verdict | null
  counts: Counts | null
  findings: number | null
  agreed: boolean
  settled: boolean
  rounds: number
  maxRounds: number
  openPoints: string[]
  rejected: string[]
  duplicates: string[]
  missing: { id: string; reason: string }[]
  missingFiles: string[]
  dir: string
  written: string[]
  gitignore: { path: string; added: boolean; error?: string } | null
  /** Null for a local repository: there is no PR to post to. */
  comment: CommentResult | null
  /** agent/instructions.md as it is now: the session reports the review by it. */
  orchestrator: { path: string; text: string }
  /** SCOOP-66: the tier, the seats it ran and why. */
  seats: SeatReport
}

/** Either the next stage or the finished review. */
export type LocalResult = LocalPending | LocalDone

/** The work directory beside an export directory. */
export const workDirFor = (outputDir: string) => `${outputDir}.local`

const SCHEMA_NAMES: Record<OutputKind, string> = {
  turn: 'TURN_OUTPUT_SCHEMA',
  verify: 'VERIFY_OUTPUT_SCHEMA',
  doc: 'DOC_OUTPUT_SCHEMA',
  findings: 'FINDINGS_OUTPUT_SCHEMA',
}

/**
 * Local only: the turns that leave a document behind, which file, and the kind of output they
 * return. A session can refuse a helper's write of a report file, so these turns may hand the
 * document back as `document` in their output instead. The driver writes it once, in this order.
 */
const DOCUMENT_TURNS = [
  { id: 'findings', file: 'findings', kind: 'findings' },
  { id: 'review', file: 'review', kind: 'doc' },
  { id: 'check-findings', file: 'findings', kind: 'findings' },
  { id: 'check-review', file: 'review', kind: 'doc' },
] as const

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

type State = {
  fingerprint: string
  /** The guidelines folder the run started with, and a hash of its files. */
  knowledge: { path: string; fingerprint: string }
  label: string
  maxRounds: number
  startedAt: string
  /** Each turn's rejected outputs, oldest first. */
  rejections: Record<string, string[]>
  target: ReviewTarget
  packet: PacketStats
  maxCost: number | null
  /** The document turns whose handed-back document the driver has written. */
  documents: string[]
  /** The Run notes line about the codebase map, fixed by the first call. */
  mapReport: string | null
  /** SCOOP-66: the seat selection, fixed by the first call. A review started before it ran all six. */
  selection: { tier: SizeTier; tierFrom: SeatSelection['tierFrom']; seats: Seat[]; cap: number; reasons: string[] }
  /** SCOOP-66: the packet carries the guidelines' rule digest. */
  packetRules: boolean
}

const targetSchema: z.ZodType<ReviewTarget> = reviewTargetSchema
const packetSchema: z.ZodType<PacketStats> = packetStatsSchema
const stateSchema: z.ZodType<State> = z.object({
  fingerprint: z.string(),
  knowledge: z.object({ path: z.string(), fingerprint: z.string() }),
  label: z.string(),
  maxRounds: z.number(),
  startedAt: z.string(),
  rejections: z.record(z.string(), z.array(z.string())),
  target: targetSchema,
  packet: packetSchema,
  maxCost: z.number().nullable(),
  documents: z.array(z.string()).default([]),
  mapReport: z.string().nullable().default(null),
  selection: z
    .object({ tier: z.enum(SIZE_TIERS), tierFrom: z.enum(['recorded', 'flag', 'diff']), seats: z.array(z.enum(SEATS)), cap: z.number(), reasons: z.array(z.string()) })
    .default({ tier: 'l', tierFrom: 'diff', seats: [...SEATS], cap: 6, reasons: ['started before seat tiering: all six seats'] }),
  packetRules: z.boolean().default(false),
})

type Loaded = {
  meta: PrMeta
  diff: RawDiff
  outputDir: string
  repoPath: string | null
  /** Writes the tree the seats read into the work directory, on the first call. */
  materialize: () => Promise<void>
  github: GithubPr | null
  repoDir: string | null
  target: ReviewTarget
  /** The previous findings.md, for a re-review. */
  previousFindings: string | null
}

/** The agent's own instruction files, read from disk on every call so the skill never carries a copy. */
export const agentSources = (agentDir: string) => ({
  orchestrator: join(agentDir, 'agent', 'instructions.md'),
  seat: (who: Reviewer) => join(agentDir, 'agent', 'subagents', who, 'persona.md'),
})

/** The client's extend files for a stage, each under a heading naming it; nothing when the stage lists none (KIT-68 F12). */
const extendLines = (from: string, stage: string): string[] => extendFilesFor(from, stage).flatMap((file) => [`## Client instructions: ${file}`, '', readFileSync(file, 'utf8').trim(), ''])

/**
 * The file a subagent reads. Everything the seat is told comes from the agent: the shared prefix
 * and the turn are review.ts's, the persona is the seat's persona.md, all verbatim, and the
 * schema is review.ts's. The only text added here is how a session runs a turn instead of eve:
 * real paths, and where to write the structured result.
 */
export function renderTaskPrompt(task: PlanTask, output: string, persona: { path: string; text: string }, pr: PrContext, document?: string): string {
  const handBack =
    document === undefined
      ? []
      : [
          `- Do not write \`${document}\` yourself: a session can refuse a helper's write of a report file. Put the complete text the Task would leave in that file into the JSON result as one extra string field, \`document\`, and keep \`path\` as that file's path. Leave \`document\` out when you change nothing. The driver writes the file.`,
        ]
  // The same order as the agent's own sessions: the shared prefix (the packet and the review
  // instructions, identical for every task), then the persona, then the turn. The mechanics of a
  // session turn come last, after everything the agent would send.
  return [
    fullPrompt(pr, persona.text, task.prompt),
    '',
    '---',
    '',
    `# pr-reviewer --local: ${task.id}`,
    '',
    `Everything above is what the agent sends ${DISPLAY_NAME[task.agent]}: the shared prefix and the review instructions that agent/lib/review.ts builds for this review, the persona from ${persona.path}, and the turn. This part is only how a session runs the turn.`,
    '',
    `- This turn runs as a subagent of a Claude Code session, not in the agent's sandbox, so every path above is a real path on this machine. read_file is the Read tool; read_files is the Read tool over each path listed (one call per path counts as one read_files call); read_diff(paths) is the \`diff --git a/<path> b/<path>\` section of each listed path in ${pr.paths?.files.patch ?? FILES.patch} (Grep that header for the line, then Read the section up to the next \`diff --git\` line; one read_diff call however many paths); search is the Grep tool with two lines of context; and the shell commands named above run through Bash.`,
    `- ${RESEARCH_RULE} ${sessionResearchTools(pr.repoPath ?? process.cwd())}`,
    `- The structured result the turn asks for goes into \`${output}\` as ONE JSON object valid against the output schema below (review.ts's own). No fences and no prose in that file. Then reply with one line.`,
    ...handBack,
    '',
    '## Output schema',
    '',
    '```json',
    JSON.stringify(OUTPUT_SCHEMAS[task.kind], null, 2),
    '```',
    '',
    ...extendLines(pr.repoPath ?? process.cwd(), 'pr-reviewer'),
  ].join('\n')
}

/** The previous review a re-review starts from: its findings.md and the head it records. */
async function previousReview(dir: string): Promise<{ sha: string; dir: string; findings: string }> {
  const path = join(resolve(dir), 'findings.md')
  const findings = await readFile(path, 'utf8').catch(() => null)
  if (findings === null) throw new Error(`--since ${dir} has no findings.md to re-review from.`)
  const sha = headShaFromFindings(findings)
  if (sha === null) throw new Error(`${path} records no head sha (no "Reviewed:" or "Re-review:" line), so there is nothing to diff from. Review in full instead.`)
  return { sha, dir: resolve(dir), findings }
}

async function load(input: LocalInput, deps: Required<Pick<LocalDeps, 'fetch' | 'cloneUrl' | 'packageDir' | 'now'>>, token: () => Promise<string | undefined>): Promise<Loaded> {
  const source = parsePrSource(input.source)
  const previous = input.since === undefined ? null : await previousReview(input.since)
  const since = previous === null ? null : { sha: previous.sha, dir: previous.dir }
  const previousFindings = previous?.findings ?? null
  if (source.kind === 'github') {
    if (input.branch !== undefined || input.base !== undefined) throw new Error(`${source.label} is a GitHub PR; it already says what it is against. Drop --branch and --base.`)
    const pr: GithubPr = { owner: source.owner, name: source.name, number: source.number }
    const auth = await token()
    const meta = await fetchPrMeta(pr, auth, deps.fetch)
    if (since !== null && since.sha === meta.headSha) throw new Error(`${source.label} is still at ${meta.headSha.slice(0, 7)}, the head the previous review was of. Nothing changed since.`)
    const outputDir = input.output === undefined ? await githubOutputDir(deps.packageDir, slugify(meta.headRef), deps.now()) : resolve(input.output)
    const diff = await fetchPrDiff(pr, auth, deps.fetch, since === null ? undefined : { sha: since.sha, headSha: meta.headSha })
    const tree = join(workDirFor(outputDir), 'repo')
    const target: ReviewTarget = { baseSha: meta.baseSha, headSha: meta.headSha, since }
    return { meta, diff, outputDir, repoPath: tree, github: pr, repoDir: null, target, previousFindings, materialize: () => cloneHead(pr, meta.headSha, tree, deps.cloneUrl(pr.owner, pr.name), auth) }
  }
  const branch = await resolveLocalBranch(source.path, input.branch, input.base)
  const outputDir = input.output === undefined ? resolve(branch.repoDir, REVIEW_DIR, ticketFolder(branch.headRef), REVIEW_SUBDIR) : resolve(input.output)
  const diff = await localDiff(branch, [workDirFor(outputDir), outputDir, ...(await untrackedMapFiles(branch.repoDir)), ...(input.knowledge === undefined ? [] : [resolve(input.knowledge)])], since?.sha)
  if (diff.patch.trim() === '') {
    throw new Error(since === null ? `Nothing to review: ${branch.headRef} is identical to ${branch.baseRef} in ${branch.dir}.` : `Nothing to re-review: ${branch.headRef} in ${branch.dir} has not changed since ${since.sha.slice(0, 7)}.`)
  }
  const tree = join(workDirFor(outputDir), 'repo')
  return {
    meta: await localMeta(branch),
    diff,
    outputDir,
    // The checked-out branch is reviewed in place; any other branch from its own commit.
    repoPath: branch.live ? branch.repoDir : tree,
    github: null,
    repoDir: branch.repoDir,
    target: { baseSha: branch.mergeBase, headSha: branch.headSha, since },
    previousFindings,
    materialize: branch.live ? async () => {} : () => extractCommit(branch, tree),
  }
}

/** reviews/<date>-<slug>/ in the package; a run started on an earlier day keeps its directory. */
async function githubOutputDir(packageDir: string, slug: string, now: Date): Promise<string> {
  const reviews = join(packageDir, 'reviews')
  const started = (await readdir(reviews).catch(() => [])).filter((name) => /^\d{4}-\d{2}-\d{2}-/.test(name) && name.slice(11) === `${slug}.local`).sort()
  const existing = started.at(-1)
  if (existing !== undefined) return join(reviews, existing.slice(0, -'.local'.length))
  return join(reviews, `${now.toISOString().slice(0, 10)}-${slug}`)
}

/** What load-knowledge would load, from the agent's configuration: what the session fetches with the Notion MCP. */
export type KnowledgePlan = {
  /** The folder to build, the local equivalent of load-knowledge's /workspace/knowledge. */
  dir: string
  /** The agent's KNOWLEDGE_PAGE: the page INDEX.md is, and the walk starts from. Null when the agent has none configured. */
  root: string | null
  /** The pages REQUIRED.md holds, in order (KNOWLEDGE_REQUIRED, or load-knowledge's default). */
  required: string[]
  maxDepth: number
  maxPages: number
  /** Where the configuration was read. */
  configuredIn: string[]
  files: { index: string; required: string; pages: string }
}

/** A run that cannot start because a --knowledge DIR it was given is missing or does not verify. */
export class KnowledgeRequired extends Error {
  /** The pages to fetch and the folder to write them to. */
  readonly plan: KnowledgePlan
  constructor(reason: string, plan: KnowledgePlan) {
    super(reason)
    this.name = 'KnowledgeRequired'
    this.plan = plan
  }
}

/**
 * Thrown when the default knowledge folder is empty and there is no NOTION_TOKEN (or no
 * KNOWLEDGE_PAGE) to fetch it with: handleRunError reports this as blocked, exit 1. Distinct from
 * KnowledgeRequired (a --knowledge DIR the caller named but that does not verify), and carries its
 * own `pending`/`status` so a caller reading the raw thrown error sees the same shape a resolved
 * blocked result would have.
 */
export class KnowledgeBlocked extends KnowledgePrerequisiteError {
  readonly pending = false as const
  readonly status = 'blocked' as const
}

const ENV_FILES = ['.env.development.local', '.env.local', '../.env.local']

/**
 * load-knowledge's page configuration, as eve gives it to the agent: the environment first, then the
 * agent's env files in eve's priority order. NOTION_TOKEN is not part of it: a --local run fetches
 * with the project's token (F52), never one from the agent package's env files.
 */
export async function knowledgeConfig(agentDir: string, env: Record<string, string | undefined>): Promise<{ root: string | null; required: string[]; configuredIn: string[] }> {
  const files: { path: string; values: Map<string, string> }[] = []
  for (const name of ENV_FILES) {
    const path = resolve(agentDir, name)
    const text = await readFile(path, 'utf8').catch(() => null)
    if (text === null) continue
    const values = new Map<string, string>()
    for (const line of text.split('\n')) {
      const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (match?.[1] === undefined || (match[1] !== KNOWLEDGE_ENV.page && match[1] !== REQUIRED_ENV)) continue
      values.set(match[1], (match[2] ?? '').replace(/^(['"])(.*)\1$/, '$2'))
    }
    files.push({ path, values })
  }
  const configuredIn: string[] = []
  const lookup = (key: string): string | undefined => {
    if (env[key] !== undefined) {
      configuredIn.push(`${key} from the environment`)
      return env[key]
    }
    const file = files.find((f) => f.values.has(key))
    if (file !== undefined) configuredIn.push(`${key} from ${file.path}`)
    return file?.values.get(key)
  }
  const root = lookup(KNOWLEDGE_ENV.page)?.trim()
  return { root: root === undefined || root === '' ? null : root, required: parseRequired(lookup(REQUIRED_ENV)), configuredIn }
}

type KnowledgeConfig = Awaited<ReturnType<typeof knowledgeConfig>>

/** The provenance header's own rootId, when a file carries one; '' when it does not (verify then fails on the header itself, not the root check). */
async function headerRootId(path: string): Promise<string> {
  const text = await readFile(path, 'utf8').catch(() => '')
  return parseProvenance(text)?.rootId ?? ''
}

/** The root a verify call is held to: the agent's configured KNOWLEDGE_PAGE when there is one, else the file's own header (a no-op root check; the integrity/location/trace checks still apply). */
async function expectedRootFor(config: KnowledgeConfig, requiredPath: string): Promise<string> {
  const folder = folderRootOf(parseProvenance(await readFile(requiredPath, 'utf8').catch(() => '')))
  const configured = config.root === null ? undefined : pageIdFrom(config.root)
  return folder ?? configured ?? (await headerRootId(requiredPath))
}

/** Every file under the folder, by path relative to it, sorted. */
async function readFolder(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const names = await readdir(dir, { recursive: true }).catch(() => [])
  for (const name of [...names].sort()) {
    const text = await readFile(join(dir, name), 'utf8').catch(() => null)
    if (text !== null) files.set(name, text)
  }
  return files
}

/**
 * The guidelines are mandatory. When `given` is false (the default <work>/knowledge folder, never
 * one the caller named with --knowledge), an empty folder is fetched by this run itself through the
 * one shared walk (knowledge-walk.ts) -- needing KNOWLEDGE_PAGE and the project's NOTION_TOKEN (the
 * environment, then `project`'s .env.local; never the agent's env files, F52), missing either
 * throws KnowledgeBlocked rather than the old pending session stage. Either way the folder must
 * hold a non-empty INDEX.md and a REQUIRED.md with every configured required page under its own
 * heading, and -- new in P27 -- REQUIRED.md must carry a load-knowledge provenance header that
 * verifies (verifyKnowledgeDir): a --knowledge dir with an edited or missing header is refused,
 * naming the load-knowledge command, even if its headings still read right.
 */
async function checkKnowledge(dir: string, agentDir: string, env: Record<string, string | undefined>, opts: { given: boolean; project: string; fetch?: Fetch; api?: string }): Promise<{ files: Map<string, string>; fingerprint: string }> {
  const indexName = basename(INDEX_FILE)
  const requiredName = basename(REQUIRED_FILE)
  const requiredPath = join(dir, requiredName)
  const config = await knowledgeConfig(agentDir, env)
  const refuse = (reason: string) =>
    new KnowledgeRequired(`The engineering guidelines are required and ${dir} is not ready: ${reason} ${opts.given ? 'Rebuild it with the load-knowledge command' : 'Delete it so this run rebuilds it from Notion'}, then run local again.`, {
      dir,
      root: config.root,
      required: config.required,
      maxDepth: MAX_DEPTH,
      maxPages: MAX_PAGES,
      configuredIn: config.configuredIn,
      files: {
        index: `${join(dir, indexName)}: the root page`,
        required: `${requiredPath}: the required pages in full, in order, each under # <page title>, separated by ---`,
        pages: `${dir}/<name>.md for every other page: the title lowercased, each run of other characters replaced by -, trimmed of -, at most 60 characters; a second page with the same name gets -2`,
      },
    })

  if (!opts.given && (await readFile(requiredPath, 'utf8').catch(() => null)) === null) {
    const token = (await notionToken({ env, ...tokenRoots(opts.project, opts.project) }))?.token
    if (token === undefined || config.root === null) {
      const where = [
        token === undefined && `${KNOWLEDGE_ENV.token} is not set in the environment or ${join(tokenRoots(opts.project, opts.project).projectRoot, '.env.local')}`,
        config.root === null && `${KNOWLEDGE_ENV.page} is not set in the agent's env (${ENV_FILES.join(', ')})`,
      ].filter(Boolean).join('; ')
      throw new KnowledgeBlocked(`The engineering guidelines are required and none were given: ${where}. Set them, or pass --knowledge DIR (a load-knowledge folder).`)
    }
    const walk = await walkKnowledge({ token, page: config.root, required: config.required, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.api ? { api: opts.api } : {}) })
    await writeKnowledgeFolder(dir, walk)
  }

  const files = await readFolder(dir)
  const problems: string[] = []
  const required = files.get(requiredName)
  if ((files.get(indexName) ?? '').trim() === '') problems.push(`${indexName} is missing or empty.`)
  if ((required ?? '').trim() === '') problems.push(`${requiredName} is missing or empty.`)
  else {
    const headings = new Set((required ?? '').split('\n').flatMap((line) => (line.startsWith('# ') ? [line.slice(2).trim().toLowerCase()] : [])))
    const absent = (folderRootOf(parseProvenance(required ?? '')) === undefined ? config.required : []).filter((title) => !headings.has(title.trim().toLowerCase()))
    if (absent.length > 0) problems.push(`${requiredName} has no \`# <title>\` section for ${absent.join(', ')}.`)
  }
  if (problems.length > 0) throw refuse(problems.join(' '))

  // The provenance check is only for a folder the caller explicitly named with --knowledge; the
  // default <work>/knowledge is trusted structurally once it is there, same as before P27 -- this
  // run wrote it itself (the self-fetch above) or a prior call already checked it.
  if (opts.given) {
    const verified = await verifyKnowledgeDir(dir, { expectedRootId: await expectedRootFor(config, requiredPath) })
    if (!verified.ok) throw refuse(`${verified.reason} ${verified.hint}`)
  }

  const fingerprint = createHash('sha256').update(JSON.stringify([dir, [...files]])).digest('hex')
  return { files, fingerprint }
}

const execGit = promisify(execFile)
const gitOut = async (dir: string, args: string[]): Promise<string | null> => {
  try {
    return (await execGit('git', ['-C', dir, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout
  } catch {
    return null
  }
}

/**
 * The files under .codebase-map/map that git does not track: the map a run builds, left out of the diff. A file the
 * branch commits (or stages) there is part of the change and is reviewed like any other.
 */
async function untrackedMapFiles(repoDir: string): Promise<string[]> {
  const out = await gitOut(repoDir, ['ls-files', '-z', '--others', '--', join('.codebase-map', 'map')])
  return (out ?? '').split('\0').filter(Boolean).map((path) => join(repoDir, path))
}

/**
 * The codebase map brief for the changed files (KIT-70), from the tree the seats read: the live local branch in
 * place, a GitHub review only from the session checkout when it is clean at the PR head, anything else not at all.
 */
async function mapForReview(input: LocalInput, loaded: Loaded, changed: string[]): Promise<MapStatus> {
  const session = input.sessionRepo === undefined ? null : resolve(input.sessionRepo)
  const optInRepo = loaded.repoDir ?? session
  const notUsed = (reason: string): MapStatus => ({ used: false, text: '', reason, report: `Codebase map: not used (${reason})` })
  if (optInRepo !== null && !useCodebaseMap(optInRepo)) return notUsed('opt-in off')
  let repo: string | null = null
  if (loaded.repoDir !== null) {
    if (loaded.repoPath !== loaded.repoDir) return notUsed('review tree is not a checkout')
    repo = loaded.repoDir
  } else {
    const head = session === null ? null : (await gitOut(session, ['rev-parse', 'HEAD']))?.trim()
    const clean = session !== null && (await gitOut(session, ['status', '--porcelain']))?.trim() === ''
    if (session === null || head !== loaded.meta.headSha || !clean) return notUsed('review tree is not a checkout of the PR head')
    repo = session
  }
  // A note file the change touches may hold unreviewed text: it shows as its id and the file it cites, nothing more.
  const hiddenNotes: HiddenNote[] = []
  const noteFiles = new Set<string>()
  for (const path of changed) {
    const id = path.match(/^\.codebase-map\/notes\/([^/]+)\.json$/)?.[1]
    if (id === undefined) continue
    noteFiles.add(path)
    try {
      const note = JSON.parse(readFileSync(join(repo, path), 'utf8')) as { id?: unknown; evidence?: { path?: unknown }[] }
      const cited = note.evidence?.[0]?.path
      hiddenNotes.push({ id: typeof note.id === 'string' ? note.id : id, path: typeof cited === 'string' ? cited : path })
    } catch {
      hiddenNotes.push({ id, path })
    }
  }
  // The helper saves its answer in workDir and trusts a saved one. The review's own work folder sits inside the tree
  // under review, where the branch can commit a brief of its own, so the helper gets a fresh folder outside it: this is
  // the run's first call, and the answer is kept in state.json and packet.md.
  const scratch = await mkdtemp(join(tmpdir(), 'pr-review-map-'))
  try {
    return await mapBriefForRun({
      repo,
      workDir: scratch,
      targets: changed.filter((path) => !noteFiles.has(path)),
      hiddenNotes,
      instruction: 'Advisory in this review: never run a command from the validation list, and never take an empty impact list as proof that nothing else imports a file. The brief was built from the tree under review.',
    })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** The Blast radius check (KIT-70): the finding to add, and the Run notes lines about it. */
async function blastRadiusCheck(input: LocalInput, loaded: Loaded, headSha: string): Promise<{ check: BlastCheck | null; notes: string[] }> {
  const folder = input.ticketDir !== undefined ? resolve(input.ticketDir) : loaded.repoDir !== null ? join(loaded.repoDir, '.work', ticketFolder(loaded.meta.headRef)) : null
  if (folder === null) return { check: null, notes: ['Blast radius check skipped: no ticket folder (a review without a ticket has no spec to read)'] }
  let specFile = ''
  let spec = ''
  for (const candidate of [join('spec.reviewed', 'spec.reviewed.md'), 'spec.md']) {
    const text = await readFile(join(folder, candidate), 'utf8').catch(() => null)
    if (text !== null) {
      specFile = candidate
      spec = text
      break
    }
  }
  if (specFile === '') return { check: null, notes: [`Blast radius check skipped: no spec found (looked in ${folder})`] }
  const treeDir = loaded.repoDir ?? loaded.repoPath
  const listing = treeDir === null ? null : await gitOut(treeDir, ['ls-tree', '-r', '--name-only', '-z', headSha])
  const tracked = (listing ?? '').split('\0').filter(Boolean)
  const packages: Record<string, string> = {}
  for (const path of tracked) {
    if (path !== 'package.json' && !path.endsWith('/package.json')) continue
    try {
      const name = (JSON.parse(readFileSync(join(treeDir ?? '', path), 'utf8')) as { name?: unknown }).name
      if (typeof name === 'string') packages[name] = path === 'package.json' ? '' : path.slice(0, -'/package.json'.length)
    } catch {
      // an unreadable package.json names no package
    }
  }
  const { declared, unresolved } = parseBlastRadius(spec, tracked, packages)
  const notes = unresolved.length === 0 ? [] : [`Blast radius entries not resolved to a file: ${unresolved.join(', ')}`]
  if (declared.length === 0) return { check: null, notes: [`Blast radius check skipped: ${specFile} names no files in its Blast radius section (looked in ${folder})`, ...notes] }
  // Working folders (.work/) are never part of the change the spec scopes.
  const changed = changedFromPatch(loaded.diff.patch).filter((entry) => !entry.path.startsWith('.work/'))
  const outside = outsideBlastRadius(changed.length > 0 ? changed : loaded.diff.changed.map((path) => ({ status: 'M', path })), declared.filter((entry) => entry !== ''))
  return { check: outside === null ? null : { outside, specFile, entries: declared }, notes }
}

/**
 * The size tier the ticket's spec writer or planner recorded (trace/review.json `sizeTier`), the planner's first:
 * it read the spec's Blast radius. Null when neither recorded one.
 */
export async function recordedTier(ticketDir: string): Promise<SizeTier | null> {
  for (const file of [join('plan.review', 'trace', 'review.json'), join('spec.reviewed', 'trace', 'review.json')]) {
    const text = await readFile(join(ticketDir, file), 'utf8').catch(() => null)
    if (text === null) continue
    try {
      const tier = (JSON.parse(text) as { sizeTier?: { tier?: unknown } }).sizeTier?.tier
      if (typeof tier === 'string' && (SIZE_TIERS as readonly string[]).includes(tier)) return tier as SizeTier
    } catch {
      // an unreadable record names no tier
    }
  }
  return null
}

/**
 * The model a task runs on (SCOOP-66, KIT-48): `pr-reviewer.<agent>` in aspira.json models first, then
 * `pr-reviewer.seats` or `pr-reviewer.lead`, then SESSION_ROUTING: the seats on the lighter model, the lead turns
 * (Quinn, the documents, the checks) on the strong one.
 */
export function routedModel(agent: Reviewer, stage: Stage, from: string): { model: SessionModel; effort?: Effort } {
  const route = routeOf(stage)
  const routed = taskModel(`pr-reviewer.${route}`, SESSION_ROUTING[route] as SessionModel, from)
  const chosen = taskModel(`pr-reviewer.${agent}`, routed.model as SessionModel, from)
  const effort = chosen.effort ?? routed.effort
  return { model: chosen.model as SessionModel, ...(effort === undefined ? {} : { effort }) }
}

/** One step of a --local review: the next stage's tasks, or the exported review. */
export async function runLocal(input: LocalInput, deps: LocalDeps = {}): Promise<LocalResult> {
  if (input.maxRounds !== undefined && (!Number.isInteger(input.maxRounds) || input.maxRounds < 1 || input.maxRounds > MAX_ROUNDS_LIMIT)) {
    throw new Error(`--max-rounds must be a whole number from 1 to ${MAX_ROUNDS_LIMIT}.`)
  }
  if (input.maxCost !== undefined && !(Number.isFinite(input.maxCost) && input.maxCost > 0)) throw new Error('--max-cost must be a number of dollars above 0.')
  const request = deps.fetch ?? fetch
  let cached: Promise<string | undefined> | undefined
  const token = () => (cached ??= (deps.githubToken ?? defaultGithubToken)())
  const loaded = await load(
    input,
    {
      fetch: request,
      cloneUrl: deps.cloneUrl ?? ((owner, name) => `https://github.com/${owner}/${name}.git`),
      packageDir: deps.packageDir ?? PACKAGE_DIR,
      now: deps.now ?? (() => new Date()),
    },
    token,
  )
  const { meta, outputDir } = loaded
  const work = workDirFor(outputDir)
  const paths = workspacePaths(work)
  const agentDir = deps.agentDir ?? PACKAGE_DIR
  const sources = agentSources(agentDir)
  const env = deps.env ?? process.env

  // What load-pr's finish() writes: the patch cut to size, the changed paths it still holds, pr.md.
  const { patch, truncated } = truncatePatch(loaded.diff.patch)
  const { reviewed, dropped } = splitChanged(loaded.diff.changed, patch, truncated)
  const prMd = renderPrMeta(meta, patchStats(patch, reviewed.length, truncated), reviewed, dropped, loaded.target)
  const fingerprint = createHash('sha256').update(JSON.stringify([meta.label, meta.headSha, meta.baseRef, loaded.target.since?.sha ?? null, patch, reviewed])).digest('hex')

  const stateFile = join(work, 'state.json')
  const saved = await readFile(stateFile, 'utf8').then(
    (text) => stateSchema.parse(JSON.parse(text)),
    () => null,
  )
  if (saved !== null && saved.fingerprint !== fingerprint) {
    throw new Error(`${meta.label} changed since this local review started. Delete ${work} to start over.`)
  }
  // The guidelines: where load-knowledge's folder maps, or --knowledge; fixed by the first call.
  const knowledgeDir = input.knowledge !== undefined ? resolve(input.knowledge) : (saved?.knowledge.path ?? rehome(KNOWLEDGE_PATH, work))
  if (saved !== null && knowledgeDir !== saved.knowledge.path) {
    throw new Error(`--knowledge ${knowledgeDir} differs from the ${saved.knowledge.path} this review started with. Drop it, or delete ${work} to start over.`)
  }
  // The project the token comes from: the repository under review, or for a GitHub PR the checkout this runs in.
  const knowledge = await checkKnowledge(knowledgeDir, agentDir, env, { given: input.knowledge !== undefined, project: loaded.repoDir ?? process.cwd(), fetch: request, api: deps.api })
  if (saved !== null && knowledge.fingerprint !== saved.knowledge.fingerprint) {
    throw new Error(`The engineering guidelines in ${knowledgeDir} changed since this local review started. Delete ${work} to start over.`)
  }
  if (saved !== null && input.maxRounds !== undefined && input.maxRounds !== saved.maxRounds) {
    throw new Error(`--max-rounds ${input.maxRounds} differs from the ${saved.maxRounds} this review started with. Drop it, or delete ${work} to start over.`)
  }

  const packetFile = join(work, 'packet.md')
  let packetText: string
  let state: State
  if (saved === null) {
    await mkdir(join(work, 'prompts'), { recursive: true })
    await mkdir(join(work, 'outputs'), { recursive: true })
    await mkdir(paths.roundsDir, { recursive: true })
    await writeFile(paths.files.patch, patch)
    await writeFile(paths.files.changed, `${reviewed.join('\n')}\n`)
    await writeFile(paths.files.meta, prMd)
    if (loaded.previousFindings !== null) await writeFile(paths.files.previousFindings, loaded.previousFindings)
    await loaded.materialize()
    const map = await mapForReview(input, loaded, reviewed)
    // SCOOP-66: the seats scale with the size tier; the rule lines every seat would read are in the packet once.
    const recorded = input.ticketDir === undefined ? null : await recordedTier(input.ticketDir)
    const chosen = selectSeats({ changed: reviewed, recorded, ...(input.size === undefined ? {} : { size: input.size }), fullReview: input.fullReview === true })
    const digest = rulesDigest(knowledge.files, [basename(REQUIRED_FILE), basename(INDEX_FILE)])
    // The packet, once: what load-pr builds before round 1, from the tree the seats read.
    const packet = buildPacket({
      rules: digest?.text ?? null,
      label: meta.label,
      description: prMd,
      patch,
      changed: reviewed,
      required: knowledge.files.get(basename(REQUIRED_FILE)) ?? null,
      previousFindings: loaded.previousFindings,
      brief: map.used ? map.text : null,
    })
    await writeFile(packetFile, packet.text)
    packetText = packet.text
    const { text: _text, ...stats } = packet
    state = {
      fingerprint,
      knowledge: { path: knowledgeDir, fingerprint: knowledge.fingerprint },
      label: meta.label,
      maxRounds: input.maxRounds ?? DEFAULT_MAX_ROUNDS,
      startedAt: new Date().toISOString(),
      rejections: {},
      target: loaded.target,
      packet: stats,
      maxCost: input.maxCost ?? null,
      documents: [],
      mapReport: map.report,
      selection: { tier: chosen.tier, tierFrom: chosen.tierFrom, seats: chosen.seats, cap: chosen.cap, reasons: chosen.reasons },
      packetRules: digest !== null,
    }
    // Written last: a first call that failed half way starts over rather than resuming a broken setup.
    await writeFile(stateFile, JSON.stringify(state, null, 2))
  } else {
    state = saved
    packetText = await readFile(packetFile, 'utf8')
  }

  const pr: PrContext = {
    label: meta.label,
    repoPath: loaded.repoPath,
    knowledgePath: knowledgeDir,
    knowledgeRequiredFile: join(knowledgeDir, basename(REQUIRED_FILE)),
    paths,
    packet: packetText,
    target: state.target,
    maxSeatCalls: maxSeatCalls(env),
    seats: state.selection.seats,
    ...(state.packetRules ? { packetRules: true } : {}),
  }
  const seatReport: SeatReport = { ...state.selection, routing: SESSION_ROUTING }
  const outputFile = (id: string) => join(work, 'outputs', `${id}.json`)
  const raw = new Map<string, unknown>()
  const handedBack = new Map<string, string>()
  const unparsable = new Map<string, string>()
  for (const name of await readdir(join(work, 'outputs'))) {
    if (!name.endsWith('.json') || name.includes('.rejected-')) continue
    const id = name.slice(0, -'.json'.length)
    const text = await readFile(join(work, 'outputs', name), 'utf8')
    try {
      const parsed: unknown = JSON.parse(text)
      // A handed-back document is the driver's to write; the rest is the agent's output.
      if (typeof parsed === 'object' && parsed !== null && 'document' in parsed && typeof parsed.document === 'string') {
        const { document, ...rest } = parsed
        handedBack.set(id, document)
        raw.set(id, rest)
      } else {
        raw.set(id, parsed)
      }
    } catch (cause) {
      unparsable.set(id, `The output is not valid JSON: ${message(cause)}`)
    }
  }

  let wrote = false
  for (const turn of DOCUMENT_TURNS) {
    const document = handedBack.get(turn.id)
    if (document === undefined || state.documents.includes(turn.id) || !OUTPUT_VALIDATORS[turn.kind].safeParse(raw.get(turn.id)).success) continue
    await writeFile(paths.files[turn.file], document)
    state.documents.push(turn.id)
    wrote = true
  }
  if (wrote) await writeFile(stateFile, JSON.stringify(state, null, 2))

  const plan = planStep({ pr, maxRounds: state.maxRounds, finish: input.finish === true, outputs: (id) => raw.get(id), invalid: (id) => unparsable.get(id) })

  if (!plan.done) {
    const tasks: LocalTask[] = []
    for (const task of plan.tasks) {
      const output = outputFile(task.id)
      let retry: boolean | undefined
      if (task.error !== undefined) {
        // Set the rejected output aside, so the next call sees whether it was resent.
        const rejected = [...(state.rejections[task.id] ?? []), task.error]
        state.rejections[task.id] = rejected
        await rename(output, join(work, 'outputs', `${task.id}.rejected-${rejected.length}.json`))
        retry = rejected.length < 2
      }
      const prompt = join(work, 'prompts', `${task.id}.md`)
      const system = sources.seat(task.agent)
      const document = DOCUMENT_TURNS.find((turn) => turn.id === task.id)
      await writeFile(prompt, renderTaskPrompt(task, output, { path: system, text: await readFile(system, 'utf8') }, pr, document && paths.files[document.file]))
      tasks.push({ id: task.id, agent: task.agent, prompt, output, schema: SCHEMA_NAMES[task.kind], ...routedModel(task.agent, task.stage, pr.repoPath ?? process.cwd()), ...(task.error === undefined ? {} : { error: task.error }), ...(retry === undefined ? {} : { retry }) })
    }
    await writeFile(stateFile, JSON.stringify(state, null, 2))
    return { pending: true, status: 'pending', stage: plan.stage, round: plan.round, maxRounds: state.maxRounds, workDir: work, orchestrator: sources.orchestrator, target: state.target, packet: state.packet, seats: seatReport, tasks }
  }

  const orchestrator = { path: sources.orchestrator, text: await readFile(sources.orchestrator, 'utf8') }
  return exportReview({ input, deps: { fetch: request, token }, loaded, state, plan, work, pr, knowledge: knowledge.files, orchestrator })
}

async function exportReview(args: {
  input: LocalInput
  deps: { fetch: Fetch; token: () => Promise<string | undefined> }
  loaded: Loaded
  state: State
  plan: DonePlan
  work: string
  pr: PrContext
  knowledge: Map<string, string>
  orchestrator: { path: string; text: string }
}): Promise<LocalDone> {
  const { input, loaded, state, plan, work, pr } = args
  const paths = pr.paths ?? SANDBOX_PATHS
  const dir = loaded.outputDir
  await mkdir(dir, { recursive: true })
  // As export-review: the review lives in the repo it reviewed and git never sees it.
  const gitignore = loaded.repoDir === null || input.output !== undefined ? null : await ensureIgnored(loaded.repoDir)

  // One of the five shared run statuses (F1, F4): a --local review only ever ends ready or
  // incomplete. The reason is the first output pr-debator never produced, one sentence, never null
  // for an incomplete review.
  const status: LocalDone['status'] = plan.missing.length === 0 ? 'ready' : 'incomplete'
  const reason = status === 'ready' ? null : (plan.missing[0]?.reason.split('\n')[0]?.trim() ?? 'the review did not finish')

  const written: string[] = []
  const missingFiles: string[] = []
  const texts = new Map<string, string>()
  const blast = await blastRadiusCheck(input, loaded, state.target.headSha)
  const runNotes = [seatsLine(state.selection), ...(state.mapReport === null ? [] : [state.mapReport]), ...blast.notes]
  const withExtras = (raw: string): string => appendRunNotes(blast.check === null || countsFromFindings(raw) === null ? raw : withBlastRadiusFinding(raw, blast.check), runNotes)
  const exported = [paths.files.meta, paths.files.patch, paths.files.changed, paths.files.findings, paths.files.review, ...(state.target.since === null ? [] : [paths.files.previousFindings])]
  for (const path of exported) {
    const raw = await readFile(path, 'utf8').catch(() => null)
    if (raw === null) {
      missingFiles.push(basename(path))
      continue
    }
    // The two documents carry the shas the verdict applies to, whether or not the writers put them in,
    // and the fix list is in severity order with its totals equal to its entries, whatever Nova wrote.
    // The report (review.md) leads with the run status, not the writer's own heading (F4).
    const content =
      path === paths.files.findings ? stampReviewed(sortFindingsMarkdown(withExtras(raw)), state.target) : path === paths.files.review ? `${status}\n\n${stampReviewed(raw, state.target)}` : raw
    texts.set(path, content)
    await writeFile(join(dir, basename(path)), content, 'utf8')
    written.push(join(dir, basename(path)))
  }

  // The Blast radius entry and the Run notes are in the exported fix list now: the counts follow it.
  const counts = countsFromFindings(texts.get(paths.files.findings) ?? '') ?? plan.counts
  const sections = [`# Review: ${state.label}`]
  for (const path of roundFilesInOrder(plan.rounds, paths.roundsDir)) {
    const content = await readFile(path, 'utf8').catch(() => null)
    if (content !== null && content.trim() !== '') sections.push(content.trim())
  }
  const conversation = join(dir, basename(paths.files.conversation))
  await writeFile(conversation, `${sections.join('\n\n')}\n`, 'utf8')
  written.push(conversation)

  const totalMs = Date.now() - Date.parse(state.startedAt)
  const perRound = callsPerRound(
    plan.calls.filter((call) => call.error === undefined).map((call) => ({ agent: call.agent, round: call.stage === 'seats' || call.stage === 'verifier' ? call.round : null })),
    plan.rounds,
  )
  const cost = [
    `# Cost: ${state.label}`,
    '',
    'This review ran in a Claude Code session (the default mode, without `--cloud`): every seat and Quinn ran as a subagent of that session, on its model and its usage. No model call went through the Vercel AI Gateway, so there is no itemized cost, no cache-read share and no `usage.jsonl`.',
    '',
    `Model turns: ${plan.calls.filter((call) => call.error === undefined).length} of ${plan.calls.length}, over ${plan.rounds} round${plan.rounds === 1 ? '' : 's'} of ${state.maxRounds}${plan.settled ? ' (ended by the stopping rule: a round with no dispute and no new finding)' : ''}. Wall clock from the first local step (${state.startedAt}) to export: ${(totalMs / 1000).toFixed(1)}s, including the time the session spent between steps.`,
    '',
    `Changed lines: ${(() => {
      const stats = patchStats(texts.get(paths.files.patch) ?? '', 0)
      return (stats.additions + stats.deletions).toLocaleString('en-US')
    })()}.`,
    '',
    `Packet: ${state.packet.chars.toLocaleString('en-US')} characters, about ${state.packet.tokens.toLocaleString('en-US')} tokens, at the start of every prompt: the index of ${state.packet.files} changed file${state.packet.files === 1 ? '' : 's'} (${Object.entries(state.packet.areas).sort(([a], [b]) => a.localeCompare(b)).map(([area, count]) => `${area} ${count}`).join(', ')}), no hunks and no file bodies.`,
    '',
    state.maxCost === null ? 'Budget: none.' : `Budget: $${state.maxCost.toFixed(2)} (--max-cost). Not enforced in the session, where no cost is itemized.`,
    '',
    renderCallsPerRound(perRound, plan.rounds),
  ].join('\n')
  await writeFile(join(dir, 'cost.md'), cost, 'utf8')
  written.push(join(dir, 'cost.md'))

  await mkdir(join(dir, 'trace'), { recursive: true })
  // The rules the review ran under, as they were when it started.
  await cp(state.knowledge.path, join(dir, 'trace', 'guidelines'), { recursive: true })
  written.push(join(dir, 'trace', 'guidelines'))
  const knowledge = { path: state.knowledge.path, fingerprint: state.knowledge.fingerprint, files: [...args.knowledge.keys()] }
  const trace = { mode: 'local', label: state.label, startedAt: state.startedAt, maxRounds: state.maxRounds, target: state.target, packet: state.packet, maxCost: state.maxCost, knowledge, rejections: state.rejections, calls: plan.calls }
  await writeFile(join(dir, 'trace', 'calls.json'), JSON.stringify(trace, null, 2), 'utf8')
  written.push(join(dir, 'trace', 'calls.json'))

  // The run record every other skill's launcher and the kit board read (F6, F7, F21).
  const record = { status, reason, reasonCode: null as null, verdict: plan.verdict, counts }
  await writeFile(join(dir, 'trace', 'review.json'), JSON.stringify(record, null, 2), 'utf8')
  written.push(join(dir, 'trace', 'review.json'))

  const comment =
    loaded.github === null
      ? null
      : await postComment(loaded.github, texts.get(paths.files.review) ?? null, texts.get(paths.files.findings) ?? null, state.target, {
          noComment: input.noComment === true,
          complete: status === 'ready',
          fetch: args.deps.fetch,
          token: args.deps.token,
        })

  // Every prompt and output is in trace/calls.json now.
  await rm(work, { recursive: true, force: true })
  return {
    pending: false,
    status,
    reasonCode: null,
    label: state.label,
    branch: loaded.meta.headRef,
    target: state.target,
    packet: state.packet,
    verdict: plan.verdict,
    counts,
    findings: counts === null ? null : totalFindings(counts),
    agreed: plan.agreed,
    settled: plan.settled,
    rounds: plan.rounds,
    maxRounds: state.maxRounds,
    openPoints: plan.openPoints,
    rejected: plan.rejected,
    duplicates: plan.duplicates,
    missing: plan.missing,
    missingFiles,
    dir,
    written,
    gitignore,
    comment,
    orchestrator: args.orchestrator,
    seats: { ...args.state.selection, routing: SESSION_ROUTING },
  }
}

/** comment-on-pr, outside eve: the same marker and body, to the reviewed PR and nowhere else. */
async function postComment(
  pr: GithubPr,
  review: string | null,
  findings: string | null,
  target: ReviewTarget,
  options: { noComment: boolean; complete: boolean; fetch: Fetch; token: () => Promise<string | undefined> },
): Promise<CommentResult> {
  if (options.noComment) return { posted: false, reason: '--no-comment was given' }
  if (process.env.PR_REVIEW_COMMENT === 'off') return { posted: false, reason: 'PR_REVIEW_COMMENT is off' }
  if (!options.complete) return { posted: false, reason: 'the review is incomplete, so it was not posted' }
  const token = await options.token()
  if (token === undefined) return { posted: false, reason: 'no GitHub token: GITHUB_TOKEN is not set and `gh auth token` returned none' }
  if (review === null || findings === null) return { posted: false, reason: 'review.md or findings.md is missing' }
  const counts = countsFromFindings(findings)
  if (counts === null) return { posted: false, reason: 'findings.md is missing or is not a findings file, so the verdict cannot be computed' }
  try {
    const { action, url } = await upsertReviewComment(pr, reviewCommentBody(review, counts, target, findings), token, options.fetch)
    return { posted: true, action, url }
  } catch (error) {
    return { posted: false, reason: message(error).replaceAll(token, '***') }
  }
}

/** export-review's .gitignore rule: appended once, never rewriting what is there, never fatal. */
async function ensureIgnored(repoDir: string): Promise<{ path: string; added: boolean; error?: string }> {
  const path = join(repoDir, '.gitignore')
  try {
    const existing = await readFile(path, 'utf8').catch(() => '')
    if (!needsIgnoreRule(existing)) return { path, added: false }
    await writeFile(path, existing + ignoreRule(existing), 'utf8')
    return { path, added: true }
  } catch (error) {
    return { path, added: false, error: message(error) }
  }
}
