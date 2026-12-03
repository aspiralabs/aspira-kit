// The size tier of a change (xs, s, m, l): a deterministic read of what the spec writer's explore
// phase found and what the idea says, with no model call. The tier picks how much review and
// planning machinery a change gets: an XS nav entry gets one critic and a lite plan, an L change the
// full fan-out. Anything that touches an API route, auth, a database schema, a migration or the
// environment/config is at least M, and an override can never take it below M.

export const SIZE_TIERS = ['xs', 's', 'm', 'l'] as const
export type SizeTier = (typeof SIZE_TIERS)[number]

export const isSizeTier = (value: unknown): value is SizeTier => typeof value === 'string' && (SIZE_TIERS as readonly string[]).includes(value)

const rank = (tier: SizeTier): number => SIZE_TIERS.indexOf(tier)
/** The larger of two tiers. */
export const maxTier = (a: SizeTier, b: SizeTier): SizeTier => (rank(a) >= rank(b) ? a : b)

/** The risk areas that put a change at M or above. */
export const RISK_KINDS = ['api', 'auth', 'schema', 'migration', 'env-config'] as const
export type RiskKind = (typeof RISK_KINDS)[number]

/**
 * What the tier is read from: the explore phase's facts (with `path:line` citations), the files it will
 * touch, and the risk areas it flagged itself (a new route file that does not exist yet). `touchesFrom`
 * says where `touches` came from: the explore phase (the default) or a spec's `## Blast radius` (the
 * fallback when explore listed none, and review mode).
 */
export type TierExploration = { facts?: readonly string[]; constraints?: readonly string[]; touches?: readonly string[] | null; risks?: readonly RiskKind[] | null; touchesFrom?: 'explore' | 'blast-radius' } | null | undefined

/** Path patterns per risk area: a touched file matching one makes the change at least M. */
const RISK_PATHS: Record<RiskKind, RegExp> = {
  api: /(?:^|\/)(?:api|trpc|routers?|server\/actions?)(?:\/|$)|(?:^|\/)route\.[cm]?[jt]s$|(?:^|\/)actions?\.[cm]?[jt]s$|(?:^|\/)middleware\.[cm]?[jt]s$/i,
  auth: /(?:^|\/)(?:auth|sessions?|permissions?|rbac|acl)(?:[./_-]|$)|[_-](?:auth|sessions?|permissions?)(?:[./_-]|$)/i,
  schema: /(?:^|\/)(?:prisma|drizzle)(?:\/|$)|\.prisma$|(?:^|\/)(?:db|database)\/[^/]*schema[^/]*$|(?:^|\/)schema\.(?:sql|graphql|gql)$/i,
  migration: /(?:^|\/)migrations?(?:\/|$)|(?:^|\/)[^/]*migrat[^/]*$/i,
  'env-config': /(?:^|\/)\.env(?:\.[^/]*)?$|(?:^|\/)env\.[cm]?[jt]s$|(?:^|\/)(?:next|vite|nuxt|astro|svelte|tailwind|webpack|turbo|vercel|docker-compose)\.config\.[^/]+$|(?:^|\/)(?:vercel|turbo)\.json$|(?:^|\/)Dockerfile$/i,
}

/**
 * Idea keywords per risk area. Deliberately narrow: "logged-in users" or "the recipes page" are not risk.
 * Only a fallback: when explore listed the files it touches, their paths decide (NOM-79: "no flat
 * saved-recipes list or endpoint exists" floored a nav label to m).
 */
const RISK_WORDS: Record<RiskKind, RegExp> = {
  api: /\b(?:api routes?|endpoints?|webhooks?|server actions?|rest api|graphql|trpc)\b/i,
  auth: /\b(?:auth(?:entication|orization)?|oauth|sso|permissions?|rbac|access control|sign[- ]?up flow|passwords?|(?:access|auth|api|session|refresh) tokens?)\b/i,
  schema: /\b(?:prisma|database schema|db schema|new (?:table|column|model)s?|data model|schema change)\b/i,
  migration: /\b(?:migrations?|backfill|migrate)\b/i,
  'env-config': /\b(?:env(?:ironment)? var(?:iable)?s?|\.env|secrets?|feature flags?|config(?:uration)? change)\b/i,
}

/** A word that negates what follows it in the same clause: "no ... endpoint", "without an API", "doesn't need a migration". */
const NEGATION = /\b(?:no|not|without|never|nor|none|neither|nothing)\b|n't\b/i
/** Where a clause ends: sentence punctuation, a comma or dash, or a conjunction that starts a new clause. */
const CLAUSE_BREAK = /[.;:!?\n]|,\s|\s[-–—]\s|\b(?:but|while|whereas|so|although|though|because|since|instead|however)\b/i

/** The first mention of a risk area's keywords in the text that no earlier word of its clause negates, or null. */
export function riskWordIn(text: string, kind: RiskKind): string | null {
  const words = new RegExp(RISK_WORDS[kind].source, 'gi')
  for (const clause of text.split(new RegExp(CLAUSE_BREAK.source, 'gi'))) {
    for (const match of clause.matchAll(words)) if (!NEGATION.test(clause.slice(0, match.index))) return match[0]
  }
  return null
}

/** A file that is UI, copy or navigation only: components, pages, styles, messages. */
const UI_ONLY = /\.(?:tsx|jsx|vue|svelte|astro|css|scss|sass|less|mdx?)$|(?:^|\/)(?:messages|locales?|i18n|translations?)\/[^/]+\.(?:json|ya?ml|po)$|(?:^|\/)[^/]*(?:nav|menu|sidebar|header|footer|tabs?|links|copy|strings|labels)[^/]*\.[cm]?[jt]s$|\.(?:test|spec)\.[cm]?[jt]sx?$/i

/** The files a fact cites as `path:line`, `path:start-end` or `path#symbol`. */
export function citedFiles(texts: readonly string[]): string[] {
  const out = new Set<string>()
  for (const text of texts) for (const match of text.matchAll(/(?:^|[\s(`'"])((?:[\w@.-]+\/)*[\w@.-]+\.[A-Za-z0-9]+)(?::\d+(?:-\d+)?|#[\w$]+)/g)) out.add(match[1]!.replace(/^\.\//, ''))
  return [...out]
}

/** The app or package a path belongs to: `apps/<name>`, `packages/<name>`, `services/<name>`, else its top-level directory ('.' for a root file). */
export function appOf(path: string): string {
  const parts = path.split('/')
  if (parts.length >= 3 && /^(?:apps|packages|services|libs|modules)$/.test(parts[0]!)) return `${parts[0]}/${parts[1]}`
  return parts.length > 1 ? parts[0]! : '.'
}

export type TierSignals = {
  /** The files the change touches: the explore phase's `touches` (a fact's citation is something read, not changed, so it never counts). */
  files: string[]
  /** Where `files` came from: the touch list, or nothing known. */
  filesFrom: 'touches' | 'none'
  apps: string[]
  /** Every risk area a touched path, the explore phase or (as a fallback) the idea names, with what named it. */
  risks: { kind: RiskKind; source: string }[]
  /**
   * What the risk floor was read from: `paths` when explore listed its touches (touched paths and the
   * risks explore flagged; the idea's words do not count), `idea` when there was no explore touch list
   * (the paths known, if any, plus the idea's un-negated keywords).
   */
  riskFrom: 'paths' | 'idea'
  /** Every touched file is UI, copy or navigation. */
  uiOnly: boolean
}

/** The signals the tier is read from. Pure, over the exploration and the idea text. */
export function tierSignals(exploration: TierExploration, idea: string): TierSignals {
  const touches = (exploration?.touches ?? []).map((path) => path.trim().replace(/^\.\//, '').replace(/[:#].*$/, '')).filter(Boolean)
  const files = [...new Set(touches)]
  const filesFrom: TierSignals['filesFrom'] = files.length ? 'touches' : 'none'
  const riskFrom: TierSignals['riskFrom'] = files.length && (exploration?.touchesFrom ?? 'explore') === 'explore' ? 'paths' : 'idea'
  const flagged = new Set(exploration?.risks ?? [])
  const risks: TierSignals['risks'] = []
  for (const kind of RISK_KINDS) {
    for (const path of files) if (RISK_PATHS[kind].test(path)) risks.push({ kind, source: path })
    if (flagged.has(kind)) risks.push({ kind, source: 'explore: flagged' })
    if (riskFrom === 'paths') continue
    const word = riskWordIn(idea, kind)
    if (word) risks.push({ kind, source: `idea: "${word}"` })
  }
  return { files, filesFrom, apps: [...new Set(files.map(appOf))].sort(), risks, riskFrom, uiOnly: files.length > 0 && files.every((path) => UI_ONLY.test(path)) }
}

/** The tier, how it was reached and why: what the run state, run-analysis.md and the Build Summary show. */
export type TierDecision = {
  tier: SizeTier
  /** The tier the signals alone give. */
  computed: SizeTier
  /** The --size the human gave, if any. */
  override: SizeTier | null
  /** --full-review: the full review and planning path whatever the tier (effective tier l). */
  fullReview: boolean
  /** The floor a risk sets (m), or null. */
  floor: SizeTier | null
  reasons: string[]
  signals: TierSignals
}

/** The tier the signals alone give. */
function computedTier(signals: TierSignals): { tier: SizeTier; reason: string } {
  const files = signals.files.length
  const apps = signals.apps.length
  // Unknown size is never shrunk: without a touch list the full path runs, exactly as before tiers.
  if (signals.filesFrom === 'none') return { tier: 'l', reason: 'no touched files known: the full path (l)' }
  if (files <= 3 && apps <= 1 && signals.uiOnly && !signals.risks.length) return { tier: 'xs', reason: `${files} file${files === 1 ? '' : 's'} in ${apps} app, UI/copy/nav only` }
  if (files <= 8 && apps <= 2 && !signals.risks.length) return { tier: 's', reason: `${files} files in ${apps} app${apps === 1 ? '' : 's'}` }
  if (files <= 20 && apps <= 3) return { tier: 'm', reason: `${files} files in ${apps} app${apps === 1 ? '' : 's'}` }
  return { tier: 'l', reason: `${files} files in ${apps} apps` }
}

/** Which source decided the risk floor, for the reason line. */
function riskSourceText(signals: TierSignals): string {
  const sources = new Set(signals.risks.map((risk) => (risk.source.startsWith('idea:') ? 'idea keywords (no explore touch list)' : risk.source === 'explore: flagged' ? 'explore\'s flagged risks' : 'touched paths')))
  return [...sources].join(' and ')
}

/**
 * The tier with its reasons. `override` (--size) wins over the signals, except that a change touching
 * an API route, auth, a schema, a migration or env/config never goes below m. `fullReview`
 * (--full-review) makes the effective tier l: the full path, as before tiers existed.
 */
export function decideTier(exploration: TierExploration, idea: string, override?: SizeTier | null, fullReview = false): TierDecision {
  const signals = tierSignals(exploration, idea)
  const computed = computedTier(signals)
  const reasons = [computed.reason]
  const floor: SizeTier | null = signals.risks.length ? 'm' : null
  if (floor) reasons.push(`risk (${[...new Set(signals.risks.map((risk) => risk.kind))].join(', ')}) from ${riskSourceText(signals)}: at least m`)
  else if (signals.riskFrom === 'paths') {
    const mentioned = RISK_KINDS.map((kind) => idea.match(RISK_WORDS[kind])?.[0]).filter(Boolean)
    if (mentioned.length) reasons.push(`no risk in the touched paths; the idea's "${mentioned.join('", "')}" is not read when explore lists touches`)
  }
  let tier = computed.tier
  if (override) {
    tier = override
    reasons.push(`--size ${override}`)
  }
  if (floor && rank(tier) < rank(floor)) {
    if (override) reasons.push(`--size ${override} cannot go below m on a risky change`)
    tier = floor
  }
  if (fullReview) {
    tier = 'l'
    reasons.push('--full-review: the full path')
  }
  return { tier, computed: floor ? maxTier(computed.tier, floor) : computed.tier, override: override ?? null, fullReview, floor, reasons, signals }
}

/** The size tier alone: xs, s, m or l. Deterministic; no model call. */
export const sizeTier = (exploration: TierExploration, idea: string, override?: SizeTier | null, fullReview = false): SizeTier => decideTier(exploration, idea, override, fullReview).tier

/** One line for run-analysis.md and the Build Summary. */
export const tierLine = (decision: Pick<TierDecision, 'tier' | 'reasons'>): string => `Size tier: **${decision.tier.toUpperCase()}** (${decision.reasons.join('; ')})`

/** The repository paths a spec's `## Blast radius` names (its kept list, not its Excluded: list): the touch list a review-mode or planner run reads the tier from. */
export function blastRadiusPaths(spec: string): string[] {
  const section = spec.match(/^## Blast radius[ \t]*$([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m)?.[1] ?? ''
  const kept = section.split(/^\s*[-*]?\s*\**Excluded\**:?/im)[0] ?? ''
  const paths = new Set<string>()
  for (const match of kept.matchAll(/`?((?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]+|[\w@-]+\.(?:tsx?|jsx?|css|scss|json|md|prisma|sql))`?/g)) paths.add(match[1]!)
  return [...paths]
}

/** The most review seats a tier runs (KIT speed: NOM-79): xs the critic, s a lens and the critic, m four lenses, l all six. */
export const MAX_REVIEWERS: Record<SizeTier, number> = { xs: 1, s: 2, m: 4, l: 6 }

/** The correction passes planning gets per tier: xs none (the lite plan is built by code), s one, m and l two. */
export const REPAIR_ROUNDS_BY_TIER: Record<SizeTier, number> = { xs: 0, s: 1, m: 2, l: 2 }

/** The most Features a spec of this tier keeps; the rest move to `## Skipped / Follow-ups`. m and l have no cap. */
export const FEATURE_CAP: Record<SizeTier, number | null> = { xs: 5, s: 8, m: null, l: null }

/** True for the tiers that run the one critic instead of research, the lenses and the reconciliation. */
export const criticTier = (tier: SizeTier | undefined): boolean => tier === 'xs' || tier === 's'

/** A `--size` flag's value: xs, s, m or l (any case), or undefined when absent. Throws naming the flag for anything else. */
export function parseSizeFlag(value: string | undefined): SizeTier | undefined {
  if (value === undefined) return undefined
  const tier = value.trim().toLowerCase()
  if (!isSizeTier(tier)) throw new Error(`--size takes xs, s, m or l, not "${value}"`)
  return tier
}
