import { z } from 'zod'
import { readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { generateText, stepCountIs, tool, type ModelMessage, type ToolSet } from 'ai'
import { gateway, structuredWithTools } from '@aspiralabs/ai/common/lib/gateway'
import { writeArtifacts } from '@aspiralabs/ai/common/lib/artifacts'
import { PLAN_EXPORT_PLACEHOLDERS } from '@aspiralabs/ai/common/lib/plan'
import { approvalOf } from '@aspiralabs/ai/common/lib/author-approval'
import { openDecisions } from '@aspiralabs/ai/common/lib/decisions'
import { connectReadTools } from '@aspiralabs/ai/common/lib/mcp'
import { modelTrace } from '@aspiralabs/ai/common/lib/model-trace'
import { renderPlanBlock } from '@aspiralabs/ai/common/lib/plan-block'
import { repository, type ExploreArea, type SourcePacketOptions } from '@aspiralabs/ai/common/lib/repository'
import { mapBriefForRun } from '@aspiralabs/ai/common/lib/codebase-map-run'
import { runAnalysis } from '@aspiralabs/ai/common/lib/run-analysis'
import { type RunStatus } from '@aspiralabs/ai/common/lib/run-status'
import { checkBusinessSpec } from '@aspiralabs/ai/common/lib/spec'
import { pageIdFrom } from '@aspiralabs/ai/common/lib/knowledge'
import type { Answer, DecisionRecord } from '@aspiralabs/ai/common/lib/decisions'
import { applyRepairPatch, litePlanSchema, litePlanToPlan, mergeDecisions, planPatchSchema, planSchema, readAnswers, renderChecks, renderDecisionsFile, renderPlan, exploreSchema, researchSchema, touchesUi, validatePlan, type Exploration, type Plan, type Research, type Touch } from './plan.ts'
import { system, researchSystem, researchInstructions, planningInstructions, repairInstructions, exploreSystem, exploreInstructions, liteInstructions } from './prompts.ts'
import { tierLine, type SizeTier } from '@aspiralabs/ai/common/lib/size-tier'
import { liteCompactPacket, planningRuleIds, planTier, repairRoundsFor, researchFromExploration, reusesExploration, specWriterHandoff, specWriterSection, tierRuleChecks, type SpecWriterHandoff } from './tier.ts'
import { excerptGuidelines } from '@aspiralabs/ai/common/lib/packet'
import { blastRadiusPaths } from '@aspiralabs/ai/common/lib/size-tier'
import { notionReadToolsFromEnv } from '@aspiralabs/ai/common/lib/notion-read'
import { CLOUD_RESEARCH_TOOLS, RESEARCH_RULE } from '@aspiralabs/ai/common/lib/research-rule'

/** The system prompts with the research rule (KIT-54): research and planning read before they report a gap. */
const researchSystemWithRule = `${researchSystem}\n\n${RESEARCH_RULE}`
const planningSystem = `${system}\n\n${RESEARCH_RULE}`
/** Tool rounds planning gets before it must submit the plan (KIT-54). */
export const PLANNING_MAX_STEPS = 8
/** Tool turns one cloud explorer gets for its area. */
export const EXPLORE_MAX_STEPS = 8
import { renderFactsBlock, researchSteps, reviewFacts } from './review-facts.ts'

/** Correction passes planning gets when its plan fails the checks a model can fix (m and l; xs none, s one: repairRoundsFor, NOM-79). */
export const REPAIR_ROUNDS = 2

export type PlanInput = { specPath: string; repoPath: string; guidelinesPath: string; outputDir?: string; uiRequired?: boolean; takeRecommended?: boolean; /** --size (NOM-79). */ size?: SizeTier; /** --full-review (NOM-79). */ fullReview?: boolean }

/** The repository snapshot a plan is grounded in, as `repository` returns it. */
export type PlanRepository = Awaited<ReturnType<typeof repository>>

/** Inputs read and checked before any model work: the same for the agent and for --local. */
export type PreparedPlan = { dir: string; spec: string; specPath: string; guidelines: string; repo: PlanRepository; uiRequired: boolean; /** Where the full required guidelines are, named in every prompt that gets only excerpts (NOM-79 speed). */ guidelinesPath?: string }

/** The ticket's working folder: the spec's own directory, or its parent when the spec came from spec.reviewed/ (the reviewer's own export). */
export function ticketFolderFor(specPath: string): string {
  const specDirectory = dirname(resolve(specPath))
  return basename(specDirectory) === 'spec.reviewed' ? dirname(specDirectory) : specDirectory
}

/** The export directory: an explicit one, else plan.review/ beside the spec (beside spec.reviewed/ for a reviewed spec). */
export function outputDirFor(input: Pick<PlanInput, 'specPath' | 'outputDir'>): string {
  return resolve(input.outputDir ?? resolve(ticketFolderFor(input.specPath), 'plan.review'))
}

/**
 * Refuse a spec the planner cannot plan from: not a business spec, or a review still awaiting resolution.
 * `approved`: the author approved this exact spec through build-feature's --approve spec-writer (KIT-84),
 * which stands in for a ready review; the banner is never edited to get past this.
 */
export function assertPlannableSpec(spec: string, approved = false): void {
  const invalidSpec = checkBusinessSpec(spec)
  if (invalidSpec.length) throw new Error(`Invalid business spec: ${invalidSpec.join('; ')}`)
  if (!approved && /Review status:\s*\*\*(?:incomplete|needs-author)\*\*/i.test(spec)) throw new Error('Resolve the spec review before planning implementation, or approve it: /aspira-build-feature <ID> --approve spec-writer --reason "<why>"')
}

/** Whether the author approved this spec, as it is now, for the ticket folder it sits in (KIT-84). */
export const specApproved = async (specPath: string, spec: string): Promise<boolean> => (await approvalOf(ticketFolderFor(specPath), 'spec-writer', spec)) !== null

/** Resolve the output directory, read the spec, guidelines and repository, and refuse inputs the planner cannot plan from. */
export async function preparePlan(input: PlanInput, signal: AbortSignal): Promise<PreparedPlan> {
  const dir = outputDirFor(input)
  for (const source of [input.specPath, input.guidelinesPath]) {
    const path = relative(dir, resolve(source))
    if (!path || (!path.startsWith('../') && path !== '..')) throw new Error('Output directory must not contain the source spec or guidelines')
  }
  const [spec, guidelines, repo] = await Promise.all([readFile(resolve(input.specPath), 'utf8'), readFile(resolve(input.guidelinesPath), 'utf8'), repository(input.repoPath, signal)])
  assertPlannableSpec(spec, await specApproved(input.specPath, spec))
  if (!guidelines.trim() || /TRUNCATED by the Notion API/i.test(guidelines)) throw new Error('A complete required-guidelines snapshot is required')
  const uiRequired = input.uiRequired ?? /\b(?:UI|screen|page|card|button|mobile|component|navigation)\b/i.test(spec)
  // The spec's path as commits cite it: repository-relative when the spec is inside the repository.
  const specFromRepo = relative(await realpath(input.repoPath), await realpath(input.specPath))
  const specPath = specFromRepo.startsWith('..') || isAbsolute(specFromRepo) ? resolve(input.specPath) : specFromRepo
  return { dir, spec, specPath, guidelines, repo, uiRequired, guidelinesPath: resolve(input.guidelinesPath) }
}

/** How much of the evidence one phase gets (NOM-79 speed): which source view, which rules' text, which files. */
export type ContextOptions = {
  /** 'packet': the budgeted source packet (explorers, research); 'index': its index (planning, rule-checks); 'none': neither (repair). */
  source?: 'packet' | 'index' | 'none'
  /** The rule ids whose text this phase gets; every other rule is named by id with the guidelines file. Absent: every required rule (research). */
  rules?: readonly string[]
  /** The files the change touches: the spec's blast radius, the spec writer's touches, research's touches. Absent: the spec's blast radius. */
  focus?: readonly string[]
  /** Texts whose path:line citations pick the source windows (the spec writer's facts). */
  facts?: readonly string[]
  /** The repository instructions (AGENTS.md, CLAUDE.md) inline (default), or only named (repair). */
  instructions?: boolean
  /** --local (NOM-79 round 2): the instructions text to inline instead of the snapshot's, without the files the session already loads. */
  instructionsText?: string
  /** --local (NOM-79 round 2): the source budget by tier (LOCAL_SOURCE_BUDGET). */
  budget?: Pick<SourcePacketOptions, 'budgetBytes' | 'window' | 'wholeLines' | 'maxOthers'>
  /** XS/S (NOM-79 round 2): each rule by its first line only, the full text named by file. */
  headlines?: boolean
}

/** Markdown links in the required guidelines: the topic pages its routing table names, by title and URL. */
export function linkedGuidelinePages(guidelines: string): string[] {
  const out = new Set<string>()
  for (const match of guidelines.matchAll(/\[([^\]\n]+)\]\((https:\/\/(?:www\.|app\.)?notion\.(?:so|com)\/[^\s)]+)\)/g)) out.add(`- ${match[1]!.trim()}: ${match[2]}`)
  return [...out]
}

/**
 * The required guidelines as one phase gets them (NOM-79 speed): the text of only the rules it checks,
 * every rule id by name, the topic pages the guidelines link to by name, and the full file's path. A
 * snapshot with no rule ids has nothing to excerpt and is given whole.
 */
export function guidelinesSection(guidelines: string, rules: readonly string[] | undefined, source: string | undefined, headlines = false): string {
  const all = requiredRules(guidelines)
  if (!all.length) return `REQUIRED GUIDELINES:\n${guidelines}`
  const wanted = rules === undefined ? all : all.filter((rule) => rules.includes(rule))
  // XS/S (NOM-79 round 2): one line per rule is enough to tell which apply to a few touched files; the file holds the rest.
  const excerpt = headlines ? wanted.map((rule) => excerptGuidelines(guidelines, [rule]).split('\n').find((line) => line.trim())?.trim().slice(0, 150) ?? rule).join('\n') : excerptGuidelines(guidelines, wanted)
  const where = source ? `the full file is ${source}` : 'the full file is the required-guidelines snapshot'
  const pages = linkedGuidelinePages(guidelines)
  const pageList = pages.length ? `\n\nGUIDELINE PAGES THE REQUIRED GUIDELINES LINK TO (by name; read one with the guideline read tool when a task depends on it):\n${pages.join('\n')}` : ''
  return `REQUIRED GUIDELINES (excerpts: the ${headlines ? 'first line' : 'text'} of the ${wanted.length} of ${all.length} required rules this phase checks; ${where}, open it for the rest and for its routing table):\nRequired rule IDs: ${all.join(', ')}\n\n${excerpt || 'No rule text is needed for this phase.'}${pageList}`
}

/** The files a plan's evidence is about: the spec's blast radius and the given touches. */
export const planFocus = (spec: string, touches: readonly string[] = []): string[] => [...new Set([...blastRadiusPaths(spec), ...touches])]

/**
 * The evidence block a phase starts from: spec, the required guidelines (excerpted to the phase's
 * rules), repository instructions and the source packet (budgeted, its index, or none).
 */
export function planContext(prepared: Pick<PreparedPlan, 'spec' | 'specPath' | 'guidelines' | 'repo' | 'guidelinesPath'>, options: ContextOptions | 'packet' | 'index' = {}): string {
  const opts: ContextOptions = typeof options === 'string' ? { source: options } : options
  const source = opts.source ?? 'packet'
  // A missing root instruction file is a fact the plan can state, not evidence it lacks.
  const root = ['AGENTS.md', 'CLAUDE.md'].filter((name) => prepared.repo.files.has(name))
  const rootNote = root.length ? '' : 'The repository has no AGENTS.md or CLAUDE.md at its root.\n'
  const focus = opts.focus ?? planFocus(prepared.spec)
  // Research reads the source packet (budgeted: the touched files and their tests in line windows); planning gets
  // only its index, since research's facts and touch list carry what they need from it; repair gets neither.
  const packet = source === 'none' ? ''
    : source === 'index' ? (prepared.repo.sourcePacketIndex?.(prepared.spec, { focus }) ?? prepared.repo.packetIndex?.(prepared.spec) ?? '')
      : (prepared.repo.sourcePacket?.(prepared.spec, { focus, ...(opts.facts ? { facts: opts.facts } : {}), ...(opts.budget ?? {}) }) ?? prepared.repo.packet(prepared.spec))
  const instructions = opts.instructions === false
    ? `REPOSITORY INSTRUCTIONS: ${root.length ? `${root.join(' and ')} at the repository root (read them for a convention a fix needs)` : 'the repository has no AGENTS.md or CLAUDE.md at its root'}.`
    : `REPOSITORY INSTRUCTIONS:\n${rootNote}${opts.instructionsText ?? prepared.repo.instructions}`
  return `BUSINESS SPEC (${prepared.specPath}):\n${prepared.spec}\n\n${guidelinesSection(prepared.guidelines, opts.rules, prepared.guidelinesPath, opts.headlines)}\n\n${instructions}${packet ? `\n\n${packet}` : ''}`
}

/** One explorer's prompt: the shared context and its area, with the packet files under it. */
export function explorePrompt(context: string, area: ExploreArea, instructions: string = exploreInstructions): string {
  return `${context}\n\nAREA: ${area.name}\nFiles of the source packet in this area:\n${area.files.map((file) => `- ${file}`).join('\n')}\n\n${instructions}`
}

/** The explorers' findings, for research's prompt: settled evidence it builds on rather than rereads. */
export function explorationsSection(explorations: readonly { area: string; result: Exploration }[]): string {
  if (!explorations.length) return ''
  return `\n\nEXPLORER FINDINGS (settled evidence for their areas; carry their touches into yours and read only what they leave open):\n${explorations.map(({ area, result }) => `AREA ${area}:\n${JSON.stringify(result)}`).join('\n\n')}`
}

/**
 * Research with the explorers' findings folded in: their facts first, then research's own, and one touch
 * per path (research's own entry wins, since it saw every area). Planning sees one research record.
 */
export function withExplorations(research: Research, explorations: readonly { result: Exploration }[]): Research {
  if (!explorations.length) return research
  const facts = [...new Set([...explorations.flatMap(({ result }) => result.facts), ...research.facts])]
  const touches = new Map<string, Touch>()
  for (const touch of explorations.flatMap(({ result }) => result.touches)) if (!touches.has(touch.path)) touches.set(touch.path, touch)
  for (const touch of research.touches ?? []) touches.set(touch.path, touch)
  return { ...research, facts, touches: [...touches.values()] }
}

/** A guideline page research read in full: Notion through the read tool, or a knowledge file in --local. */
export type GuidelinePage = { source: string; markdown: string }

/**
 * The guideline pages research read, by name (NOM-79 speed): planning used to get every page in full,
 * on every planning and repair turn. Research's checks carry what applies; a task that depends on a page
 * reads it with the guideline read tool.
 */
export function guidelinePagesSection(pages: GuidelinePage[]): string {
  return pages.length ? `\n\nGUIDELINE PAGES READ DURING RESEARCH (by name; research's checks carry what applies. Read one again only when a task depends on a rule its checks do not state):\n${pages.map((page) => `- ${page.source}`).join('\n')}` : ''
}

/** What research is told when it replies without submitting while turns remain. */
export function researchContinue(turnsLeft: number): string {
  return `You replied without calling submit_research, and you have ${turnsLeft} turns left. Research gathers evidence; it does not write the plan. Keep reading: open the files, guideline topic pages and kit configuration you have not read yet that the plan will depend on, batching reads. Then call submit_research.`
}

/** Why research's gaps were sent back: it still has turns, so it reads them instead. */
export function researchGapsRefusal(gaps: string[], turnsLeft: number, guidelineTools: string[]): string {
  const pages = guidelineTools.length ? ` Read guideline topic pages with ${guidelineTools.join(' and ')}.` : ''
  return `Not accepted: you have ${turnsLeft} turns left, so read these now instead of listing them as gaps.${pages} Kit configuration is under node_modules/@aspiralabs/config/ and readable with read_files. Then submit again, keeping as gaps only what you tried and failed to read:\n${gaps.map((gap) => `- ${gap}`).join('\n')}`
}

/**
 * The author's answers from the previous plan's trace/decisions.md, as settled input for research and
 * planning (KIT-89, as the spec reviewer treats ## Decisions, KIT-36). The agent's own ticks are not
 * the author's and stay out. A decision listed again keeps its id in front, so the export applies the
 * tick by id (mergeDecisions, KIT-90).
 */
export function authorDecisionsSection(answers: readonly Answer[]): string {
  const settled = answers.filter((answer) => answer.takenByAgent !== true)
  if (!settled.length) return ''
  const lines = settled.map((answer) => `- ${answer.id} — ${answer.question}\n  The author's answer: ${answer.answer}`)
  return `\n\nAUTHOR DECISIONS (answered by the author in the previous plan's trace/decisions.md; settled input):\n${lines.join('\n')}\nPlan the author's answer to each, never another option, even where a recommended option says otherwise, and never raise one again as an open question under these or other words. List each in decisions with its question exactly as written here, its id in front, and the author's answer, word for word, among its options, so the plan records it as the author's.`
}

/** The research phase's user prompt, with the spec reviewer's reusable facts (reviewFacts/renderFactsBlock) appended when there are any, and the author's answered decisions. */
export function researchPrompt(context: string, instructions: string = researchInstructions, factsBlock: string = '', explorations: string = '', answers: readonly Answer[] = []): string {
  return `${context}${explorations}${authorDecisionsSection(answers)}\n\n${instructions}${factsBlock}`
}

/**
 * The decisions research already raised, as a rule for planning (KIT-34): the same question under
 * other words is not raised again, and the plan builds the recommended option, so research and
 * planning never take opposite answers to one question.
 */
export function raisedDecisionsSection(research: Pick<Research, 'decisions'>): string {
  if (!research.decisions.length) return ''
  const lines = research.decisions.map((decision) => `- ${decision.question} (recommended: ${decision.recommended})`)
  return `\n\nDECISIONS RESEARCH ALREADY RAISED:\n${lines.join('\n')}\nDo not raise any of these again, under these or other words; plan the recommended option of each, and say so in the task that depends on it. Raise only a product question none of them covers.`
}

/** The planning phase's user prompt, over the submitted research and the author's answered decisions. */
export function planningPrompt(context: string, research: Research, instructions: string = planningInstructions, pages: GuidelinePage[] = [], answers: readonly Answer[] = [], guidelines?: string): string {
  return `${context}\n\nRESEARCH:\n${JSON.stringify(research)}${guidelinePagesSection(pages)}${guidelines === undefined ? '' : ruleCoverageSection(guidelines, research)}${raisedDecisionsSection(research)}${authorDecisionsSection(answers)}\n\n${instructions}`
}

/**
 * The planning prompt for a correction pass: the previous plan and the checks it failed, over a compact
 * context (NOM-79 speed). Research's facts and the source packet were in planning's prompt and the plan
 * carries what it took from them, so a repair gets only research's touch list, the decisions, and the
 * text of the rules its checks name.
 */
export function repairPrompt(context: string, research: Research, plan: Plan, issues: string[], instructions: string = repairInstructions, pages: GuidelinePage[] = [], answers: readonly Answer[] = []): string {
  const compact = { touches: research.touches ?? [], decisions: research.decisions }
  return `${context}\n\nRESEARCH (its touch list and decisions; its facts were settled in the plan. Read a file only for a line a fix needs):\n${JSON.stringify(compact)}${guidelinePagesSection(pages)}${raisedDecisionsSection(research)}${authorDecisionsSection(answers)}\n\nPREVIOUS PLAN:\n${JSON.stringify(plan)}\n\nPLAN CHECKS:\n${issues.map((issue) => `- ${issue}`).join('\n')}${missingTestKindHint(issues)}\n\n${instructions}`
}

/**
 * The validator's test-kind rule (validatePlan): S, M and L plans need at least one `unit` and one
 * `integration` test; only XS is exempt. Stated next to the test rules of the S combined prompt, which
 * once wrote eight unit tests and no integration test (NOM-79 round 2, candidate-3).
 */
export const TEST_KINDS_RULE = 'TEST KINDS (validated; the plan is incomplete without them): on S, M and L the plan\'s tests include at least one case of kind "unit" AND at least one of kind "integration"; only XS is exempt. A change with little server behaviour of its own still needs the integration case: it may pin an unchanged contract a changed surface relies on (the route, query or middleware redirect the new link or screen reads). Like every case, it is written by a tests task that lists its id in testIds and its Feature ids in featureIds, and every implementation task of those Features depends on that tests task.'

/**
 * What a correction pass is told when the plan lacks a test kind (NOM-79 round 2, candidate-3): the
 * repair added the integration cases and the change that creates their file, but no task listed their
 * ids, so the merged plan failed six checks instead of one and was discarded. Names every link the
 * validator checks for a new case.
 */
export function missingTestKindHint(issues: readonly string[]): string {
  const kinds = issues.map((issue) => /^Missing (unit|integration) tests$/.exec(issue)?.[1]).filter((kind) => kind !== undefined)
  if (!kinds.length) return ''
  return `\n\nADDING THE MISSING ${kinds.join(' AND ').toUpperCase()} TEST: add the case to "tests" with kind ${kinds.map((kind) => `"${kind}"`).join(' or ')} (S, M and L need at least one unit and one integration case; an integration case may pin an unchanged contract a changed surface relies on). Then return, whole, the tests task that writes its file (its create or modify change of that path) with the new id in its testIds and the case's Feature ids in its featureIds; make every implementation task of those Features depend on that tests task (directly or through an earlier task), returning each task you change; and add the id to the verification task's testIds. A case no tests task lists in testIds fails "Test case has no writing task", and a file a tests task writes for no listed case fails "Test task changes a non-test target".`
}

/** The rule ids a set of plan checks names (`Uncovered guideline: REV-002`, or a rule cited in a problem). */
export const rulesNamed = (issues: readonly string[]): string[] => [...new Set(issues.flatMap((issue) => [...issue.matchAll(/\b([A-Z]{2,10}-\d+)\b/g)].map((match) => match[1]!)))]

/** A correction pass's context (NOM-79 speed): the spec, the text of the rules its checks name and of the planning rules, the instructions by name, no source. */
export const repairContext = (prepared: Pick<PreparedPlan, 'spec' | 'specPath' | 'guidelines' | 'repo' | 'guidelinesPath'>, issues: readonly string[]): string =>
  planContext(prepared, { source: 'none', instructions: false, rules: [...new Set([...rulesNamed(issues), ...planningRuleIds(prepared.guidelines, requiredRules(prepared.guidelines))])] })

/** The rules planning gets the text of (NOM-79 speed): those research's checks leave uncovered, and those that bear on tests and verification. */
export function planningRules(guidelines: string, research: Pick<Research, 'checks'> | null): string[] {
  const all = requiredRules(guidelines)
  const uncovered = uncoveredRules(guidelines, research?.checks ?? [])
  return [...new Set([...uncovered, ...planningRuleIds(guidelines, all)])]
}

/** What planning is told about rule checks: research's stand, and the rules still needing one. */
export function ruleCoverageSection(guidelines: string, research: Pick<Research, 'checks'>): string {
  const all = requiredRules(guidelines)
  if (!all.length) return ''
  const uncovered = uncoveredRules(guidelines, research.checks)
  return `\n\nRULE CHECKS: research's checks cover ${all.length - uncovered.length} of the ${all.length} required rules and stand as the plan's; ${uncovered.length ? `the plan adds a check for each of: ${uncovered.join(', ')}` : 'the plan adds a check only where a task changes how a rule applies'}.`
}

/** The rule IDs the required guidelines define. */
export function requiredRules(guidelines: string): string[] {
  return [...new Set([...guidelines.matchAll(/^(?:#{1,6}\s+|\*\*|[-*]\s+)?([A-Z]{2,10}-\d+)\b/gm)].map((match) => match[1]!))]
}

/** The rule IDs a check names. A check may name several, as `REV-001/002`. */
const rulesOf = (check: { rule: string }): string[] => [...check.rule.matchAll(/([A-Z]{2,10})-(\d+(?:\/\d+)*)/g)].flatMap((match) => match[2]!.split('/').map((n) => `${match[1]}-${n}`))

/** A compact not-applicable group (NOM-79 round 2): one check whose rule starts with `n/a` and names every rule it covers. */
export const isCompactGroup = (check: { rule: string }): boolean => /^\s*n\/a\b/i.test(check.rule)

/** Whether a tier takes compact checks: XS and S do, M and L (and no tier) need a check per rule as before. */
export const compactChecksTier = (tier?: SizeTier): boolean => tier === 'xs' || tier === 's'

/**
 * Required rule IDs no check names. `tier` xs or s: a compact `n/a: REV-002, REV-003, ...` group counts
 * for every rule it names; on m, l or no tier such a group counts for none of them, so an M/L plan still
 * needs one reasoned check per rule.
 */
export function uncoveredRules(guidelines: string, checks: { rule: string }[], tier?: SizeTier): string[] {
  const counted = compactChecksTier(tier) ? checks : checks.filter((check) => !isCompactGroup(check))
  const covered = new Set(counted.flatMap(rulesOf))
  return requiredRules(guidelines).filter((rule) => !covered.has(rule))
}

/** What an XS/S phase is told about rule checks (NOM-79 round 2): short rows, the rules that do not apply in one group. */
export const COMPACT_CHECKS = 'Checks are compact on this small change: one check per rule that applies to the touched paths, its evidence in one short line (a path:line, a path#symbol or the rule\'s own words), and ONE check for every rule that does not apply to them: {"rule": "n/a: <every such rule ID, comma-separated>", "evidence": "<one line: why none of them applies to the touched paths>"}. Every required rule ID appears in exactly one check.'

/** The answer to the ask for still-missing rule checks: checks only (KIT-81). */
export const ruleChecksSchema = planSchema.pick({ checks: true })

/**
 * The last ask before a required rule counts as uncovered (KIT-81): once research and the correction
 * passes are done, planning is asked once for only the rules no check names. A rule judged not to
 * apply is easy to skip; SCOOP-4's spec review ended incomplete on three of them.
 */
export function ruleChecksPrompt(context: string, research: Research, plan: Plan, missing: string[], pages: GuidelinePage[] = []): string {
  return `${context}\n\nRESEARCH:\n${JSON.stringify(research)}${guidelinePagesSection(pages)}\n\nPLAN:\n${JSON.stringify(plan)}\n\nThe research and the plan have no check for these required rules: ${missing.join(', ')}. Return checks for only these rules, one per rule naming its rule ID: how the plan meets it, with evidence, or a one-line reason it does not apply to this plan. A rule that does not apply still needs its own check. Change nothing else.`
}

/** The plan with the asked-for checks added: only those that name a missing rule. */
export function withRuleChecks(plan: Plan, checks: Plan['checks'], missing: string[]): Plan {
  return { ...plan, checks: [...plan.checks, ...checks.filter((check) => rulesOf(check).some((rule) => missing.includes(rule)))] }
}

/** The problems a correction pass can fix: structural plan errors and required rules no check covers (not on xs, NOM-79). */
export function planIssues(args: { spec: string; guidelines: string; repo: Pick<PlanRepository, 'files' | 'tracked'>; research: Research | null; plan: Plan; tier?: SizeTier }): string[] {
  const checks = [...(args.research?.checks ?? []), ...args.plan.checks]
  return [...validatePlan(args.plan, args.spec, args.repo.files, args.repo.tracked, { ...(args.tier ? { tier: args.tier } : {}) }), ...(args.tier === 'xs' ? [] : uncoveredRules(args.guidelines, checks, args.tier).map((rule) => `Uncovered guideline: ${rule}`))]
}

/** planning-lite's prompt (NOM-79): the spec, repository instructions, the packet index, the compact packet and the spec writer's exploration; no full guidelines, no source packet. */
export function litePrompt(args: { prepared: Pick<PreparedPlan, 'spec' | 'specPath' | 'guidelines' | 'repo'>; handoff: SpecWriterHandoff; research: Research | null; guidelinesSource: string; answers?: readonly Answer[]; instructions?: string; prefix?: string; /** --local (NOM-79 round 2): the repository instructions without what the session already loads. */ repositoryInstructions?: string }): string {
  const { prepared, handoff, research } = args
  const facts = research?.facts ?? handoff.exploration?.facts ?? []
  const touches = [...(handoff.exploration?.touches ?? []), ...(research?.touches ?? []).map((touch) => touch.path)]
  const packet = liteCompactPacket({ spec: prepared.spec, guidelines: prepared.guidelines, ruleIds: requiredRules(prepared.guidelines), files: [...new Set([...prepared.repo.files.keys(), ...prepared.repo.tracked])], facts, touches, guidelinesSource: args.guidelinesSource })
  const index = prepared.repo.packetIndex?.(prepared.spec) ?? ''
  const exploration = handoff.exploration ? `\n\nSPEC WRITER EXPLORATION (beyond the facts above; settled evidence, verify before relying on it):\n${JSON.stringify({ constraints: handoff.exploration.constraints, uiEvidence: handoff.exploration.uiEvidence, touches: handoff.exploration.touches })}` : ''
  const touchList = research?.touches?.length ? `\n\nRESEARCH TOUCHES:\n${JSON.stringify(research.touches)}` : ''
  return `${args.prefix ?? ''}BUSINESS SPEC (${prepared.specPath}):\n${prepared.spec}\n\nREPOSITORY INSTRUCTIONS:\n${args.repositoryInstructions ?? prepared.repo.instructions}\n\n${index}\n\n${packet}${exploration}${touchList}${authorDecisionsSection(args.answers ?? [])}\n\n${args.instructions ?? liteInstructions}`
}

/** The S planner's one phase (NOM-79 round 2): research and planning in one subagent, its output split by the runner. */
export const researchPlanSchema = z.object({ research: researchSchema, plan: planSchema })
export type ResearchPlan = z.infer<typeof researchPlanSchema>

/**
 * The S planner's combined prompt (NOM-79 round 2): the evidence once (spec, rules, the budgeted source
 * packet, the spec writer's exploration), then the agent's research instructions and its planning
 * instructions, answered as one `{ research, plan }` object. Research's touch list and checks are the
 * plan's starting point, as in the two-phase path; nothing is read twice.
 */
export function researchPlanPrompt(args: { context: string; researchInstructions?: string; planningInstructions?: string; factsBlock?: string; exploration?: string; answers?: readonly Answer[]; pages?: GuidelinePage[] }): string {
  return `${args.context}${args.exploration ?? ''}${guidelinePagesSection(args.pages ?? [])}${authorDecisionsSection(args.answers ?? [])}${args.factsBlock ?? ''}

THIS IS AN S CHANGE: ONE PHASE RESEARCHES AND PLANS. Answer with one object, {"research": ..., "plan": ...}. Do the research first, from the evidence above and only the reads it leaves open, then write the plan from that research without reopening what it already cites. Keep both compact: facts one line each with their citation, the plan's instructions intent only. ${COMPACT_CHECKS} Research's checks stand as the plan's: the plan's checks list only a rule a task changes how it applies (often none).

RESEARCH (the "research" field):
${args.researchInstructions ?? researchInstructions}

PLAN (the "plan" field; RESEARCH below means your own "research" field):
${args.planningInstructions ?? planningInstructions}

${TEST_KINDS_RULE}`
}

/** The MCP tools, with every successful guideline-page read kept in `pages` (once per page) for planning. */
export function readingGuidelines(tools: ToolSet, pages: GuidelinePage[]): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, definition]) => {
    if (!/read_guideline$/.test(name) || !definition.execute) return [name, definition]
    const execute = definition.execute
    return [name, { ...definition, execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
      const output = await execute(input, options)
      const text = (output as { content?: { type?: string; text?: string }[]; isError?: boolean })
      const body = text.isError ? undefined : text.content?.find((part) => part.type === 'text')?.text
      try {
        const page = body === undefined ? undefined : JSON.parse(body) as { source?: string; markdown?: string }
        if (page?.source && page.markdown && !pages.some((known) => known.source === page.source)) pages.push({ source: page.source, markdown: page.markdown })
      } catch { /* not a page payload: nothing to keep */ }
      return output
    } }]
  }))
}

/** Notion page ids the required guidelines link to, in order of first appearance. */
export function linkedGuidelineIds(guidelines: string): string[] {
  const ids = [...guidelines.matchAll(/https:\/\/(?:www\.|app\.)?notion\.(?:so|com)\/[^\s<>")\]]+/g)].map((match) => pageIdFrom(match[0])).filter((id) => id !== undefined)
  return [...new Set(ids)]
}

/** Read each linked guideline page research did not, through the same read tool, so it lands in `pages`. */
export async function readLinkedGuidelines(tools: ToolSet, guidelines: string, pages: GuidelinePage[], signal: AbortSignal): Promise<void> {
  const reader = Object.entries(tools).find(([name]) => /read_guideline$/.test(name))?.[1]
  if (!reader?.execute) return
  const known = () => new Set(pages.map((page) => pageIdFrom(page.source)))
  for (const id of linkedGuidelineIds(guidelines)) {
    if (signal.aborted) return
    if (known().has(id)) continue
    // A page that cannot be read stays out; planning names what it lacks.
    await Promise.resolve(reader.execute({ page: id }, { toolCallId: `linked-${id}`, messages: [], context: {}, abortSignal: signal })).catch(() => undefined)
  }
}

/**
 * True when a UI plan lacks the successful catalog read it requires. A successful list_components
 * is the requirement; get_component reads are expected for the components the plan uses, but a
 * catalog with nothing in it (a project whose UI package has no docs yet) has nothing to get, so
 * they are never a condition the check can hold (KIT-35).
 */
export function missingUiReads(uiRequired: boolean, reads: { tool: string; ok: boolean }[]): boolean {
  return uiRequired && !reads.some((read) => read.ok && read.tool.endsWith('__list_components'))
}

/** ready: structural checks passed; needs-author: product decisions remain; incomplete: anything else. */
export type PlanStatus = 'ready' | 'needs-author' | 'incomplete'

/**
 * The plan's status and every reason it is not ready, in the order the agent reports them. Sets
 * plan.decisions to the merged decisions; `answers` are the author's ticks from the previous plan.
 * `takeRecommended` (threaded from the driver through to plan.ts's mergeDecisions) takes every
 * decision still open as the agent's recommended option; the status rule (needs-author only while a
 * decision is open) is unchanged, so a run with nothing left open is ready.
 */
export function assessPlan(args: { spec: string; guidelines: string; repo: Pick<PlanRepository, 'gaps' | 'files' | 'tracked'>; research: Research | null; plan: Plan | null; phaseErrors: { phase: string; error: string | null }[]; uiRequired: boolean; reads: { tool: string; ok: boolean }[]; cancelled: boolean; answers?: Answer[]; takeRecommended?: boolean; /** NOM-79: xs relaxes the test kinds and records the guideline checks as n/a by tier. */ tier?: SizeTier }): { status: PlanStatus; problems: string[]; openGaps: string[]; decisions: DecisionRecord[] } {
  const { spec, guidelines, repo, research, plan } = args
  // Snapshot gaps (files not indexed for size) are notes in the evidence packet, never a problem (KIT-29).
  const problems: string[] = []
  for (const phase of args.phaseErrors) if (phase.error) problems.push(`${phase.phase}: ${phase.error}`)
  if (!research) problems.push('Research unavailable')
  if (!plan) problems.push('No structured plan produced')
  // A gap research still had after its turns is a note for the approver, never a problem (KIT-54): it names what it looked for and could not settle.
  const openGaps: string[] = (research?.gaps ?? []).map((gap) => `Research gap: ${gap}`)
  if (plan && openGaps.length) plan.notes = [...(plan.notes ?? []), ...openGaps.filter((note) => !(plan.notes ?? []).includes(note))]
  // A spec that mentions a page or a card is not UI work; a plan that writes UI files is.
  const catalogMissing = missingUiReads(args.uiRequired && (plan === null || touchesUi(plan)), args.reads)
  if (plan) {
    // A gap about the UI catalog (an empty listing, a failed get_component) is a note once the listing itself succeeded (KIT-37): there is nothing more to read.
    const catalogGap = (gap: string) => /list_components|get_component|ui catalog|component docs|aspiralabs-ui|@aspiralabs\/ui/i.test(gap)
    // Every plan gap is a note too (KIT-54): listed on the plan and in the summary for the approver; the UI catalog's own gap stays a problem only while the listing itself failed (KIT-37).
    const [notes, gaps] = catalogMissing ? [plan.gaps.filter((gap) => !catalogGap(gap)), plan.gaps.filter(catalogGap)] : [plan.gaps, []]
    if (notes.length) plan.notes = [...(plan.notes ?? []), ...notes.filter((note) => !(plan.notes ?? []).includes(note))]
    openGaps.push(...notes.map((gap) => `Plan gap: ${gap}`))
    problems.push(...validatePlan(plan, spec, repo.files, repo.tracked, { ...(args.tier ? { tier: args.tier } : {}) }), ...gaps.map((gap) => `Plan gap: ${gap}`))
  }
  if (catalogMissing) problems.push('UI planning requires a successful list_components MCP read')
  if (args.cancelled) problems.push('Planning cancelled')
  const uncovered = uncoveredRules(guidelines, [...(research?.checks ?? []), ...(plan?.checks ?? [])], args.tier)
  // XS (NOM-79): no guideline coverage check; the rules are recorded as not applicable by tier instead.
  if (args.tier === 'xs') { if (plan && uncovered.length) plan.checks = [...plan.checks, ...tierRuleChecks(uncovered, 'xs')] }
  else for (const rule of uncovered) problems.push(`Uncovered guideline: ${rule}`)
  const decisions = mergeDecisions([research?.decisions ?? [], plan?.decisions ?? []], args.answers ?? [], args.takeRecommended ?? false)
  if (plan) plan.decisions = decisions
  const status: PlanStatus = problems.length ? 'incomplete' : decisions.some((decision) => decision.decidedBy === 'open') ? 'needs-author' : 'ready'
  return { status, problems, openGaps, decisions }
}

/** `problems` with any occurrence of `repoPath` (absolute) made repository-relative: the Plan page's
 * block never carries a host's own filesystem layout (F36). */
function repositoryRelative(problems: readonly string[], repoPath: string): string[] {
  const root = `${resolve(repoPath).replace(/\/+$/, '')}/`
  return problems.map((problem) => problem.split(root).join(''))
}

/** The report files that do not depend on how the models were called. `repoPath` is the repository
 * root: used only to redact it out of `problems` before they reach the Plan page's block. */
export function planReportFiles(args: { prepared: PreparedPlan; specPath: string; repoPath: string; research: Research | null; plan: Plan | null; status: string; problems: string[]; decisions: DecisionRecord[] }): Record<string, string> {
  const { prepared, research, plan, status, problems, decisions } = args
  const files: Record<string, string> = {
    'trace/spec.original.md': prepared.spec, 'trace/guidelines.md': prepared.guidelines,
    'trace/research.json': JSON.stringify(research, null, 2), 'trace/plan.json': JSON.stringify(plan, null, 2),
    'trace/checks.md': renderChecks(status, problems),
    'trace/decisions.md': renderDecisionsFile(status, decisions),
  }
  if (plan) {
    const rendered = renderPlan(plan, status, { specPath: args.specPath, commit: prepared.repo.commit, dirty: prepared.repo.dirty }, problems, decisions)
    // The Plan page's block carries plan.json and the gate fields so a fresh pull can rebuild them
    // (F36): pageTextSha256 is unknown until the pushed page is read back once (ticket-flow.ts's
    // planner verify step fills it in with a second, final push).
    files['plan.reviewed.md'] = renderPlanBlock({
      pageMarkdown: rendered,
      plan,
      review: { status, decisions, repoCommit: prepared.repo.commit, problems: repositoryRelative(problems, args.repoPath) },
      pageTextSha256: null,
    })
  }
  return files
}

/** Run the planner: research, then planning, then validation and export to plan.review/. */
export async function runPlan(input: PlanInput, options: { signal?: AbortSignal; progress?: (phase: string) => void } = {}) {
  const started = Date.now()
  const preparation = options.signal ?? new AbortController().signal
  const prepared = await preparePlan(input, preparation)
  const { dir, spec, guidelines, repo, uiRequired } = prepared
  // The previous plan's trace/decisions.md, with the options the author ticked, is read before the run replaces it:
  // research and planning get the author's answers as settled input (KIT-89), and the export applies them.
  const answers = await readAnswers(dir)
  const mcp = await connectReadTools(process.env.MCP_READ_CONNECTIONS, preparation)
  const prepareMs = Date.now() - started
  const trace = modelTrace(started, options.signal)
  const models = { explore: process.env.SPEC_PLAN_EXPLORE_MODEL || 'anthropic/claude-haiku-4.5', research: process.env.SPEC_PLAN_RESEARCH_MODEL || 'anthropic/claude-opus-5.5', planning: process.env.SPEC_PLAN_MODEL || 'openai/gpt-6.1-sol' }
  let plan: Plan | null = null
  let research: Research | null = null
  const pages: GuidelinePage[] = []
  // The Notion read tools ride on the integration token (KIT-54): any page or database, not only the guideline topics.
  const readTools = { ...readingGuidelines(mcp.tools, pages), ...notionReadToolsFromEnv() }
  // The spec reviewer's own facts, reused when they still describe this spec and commit (F33-F35):
  // research then gets a smaller turn budget and the facts block in its prompt.
  const facts = await reviewFacts({ folder: ticketFolderFor(input.specPath), repoPath: input.repoPath, repo: { commit: repo.commit, dirty: repo.dirty } })
  const steps = researchSteps(facts.included)
  // KIT-70: a cloud run never reads the codebase map; the helper's report line says why (opt-in off before cloud run).
  const map = await mapBriefForRun({ repo: input.repoPath, workDir: dir, cloud: true })
  const mapReport = map.report
  // The size tier (NOM-79): the spec writer's, reused with its exploration, unless --size or --full-review says otherwise.
  const handoff = await specWriterHandoff(ticketFolderFor(input.specPath))
  const sized = planTier(spec, handoff, input.size, input.fullReview ?? false)
  const tier = sized.tier
  // XS with the spec writer's exploration: no explorers and no research; planning-lite starts from it.
  const lite = tier === 'xs' && handoff.exploration !== null
  // XS and S with the spec writer's exploration: no explorers; S still researches, from that exploration.
  const reuse = reusesExploration(tier, handoff)
  // The source packet is budgeted to what the change touches (NOM-79 speed): the blast radius and the spec writer's touches.
  const handoffFacts = [...(handoff.exploration?.facts ?? []), ...facts.facts]
  const focus = planFocus(spec, handoff.exploration?.touches ?? [])
  const context = planContext(prepared, { source: 'packet', focus, facts: handoffFacts })
  try {
    // Explorers read the spec's areas of the repository in parallel first, so research starts from their
    // findings instead of reading everything itself. One that fails leaves its area to research.
    const areas = reuse ? [] : (repo.areas?.(spec, focus) ?? [])
    if (areas.length) options.progress?.('explore')
    // Each explorer gets the packet of its own area's files and no rule text: it gathers evidence, it checks no rule.
    const exploreContext = (area: ExploreArea) => planContext(prepared, { source: 'packet', rules: [], focus: area.files, facts: handoffFacts })
    const explorations = (await Promise.all(areas.map((area, index) => trace.invoke({ phase: `explore-${index + 1}`, model: models.explore, prompt: explorePrompt(exploreContext(area), area) }, async (signal, hooks) => {
      const output = await structuredWithTools({ model: gateway(models.explore), system: exploreSystem, prompt: `${explorePrompt(exploreContext(area), area)}\n\n${CLOUD_RESEARCH_TOOLS}`, schema: exploreSchema, tools: repo.tools, maxSteps: EXPLORE_MAX_STEPS, maxOutputTokens: 12_000, reasoning: 'low', submitName: 'submit_exploration', abortSignal: signal, ...hooks })
      return { area: area.name, result: exploreSchema.parse(output) }
    })))).filter((exploration) => exploration !== null)
    if (lite) research = researchFromExploration(handoff.exploration!)
    if (!lite) options.progress?.('research')
    const prompt = researchPrompt(context, researchInstructions, renderFactsBlock(facts), `${explorationsSection(explorations)}${reuse ? specWriterSection(handoff) : ''}`, answers)
    if (!lite) research = await trace.invoke({ phase: 'research', model: models.research, prompt }, async (signal, hooks) => {
      let submitted: Research | undefined
      // Until its last turn, research cannot submit checks that leave a required rule out: the
      // refusal names the missing rules and research continues. The last turn takes what it has.
      // A first submission that lists gaps while turns remain is refused once: research reads them
      // instead, and keeps only what it tried and failed to read.
      let lastTurn = false
      let turn = 0
      let gapsRefused = false
      const guidelineTools = Object.keys(mcp.tools).filter((name) => /guideline/i.test(name))
      const submit = async (value: Research) => {
        const missing = uncoveredRules(guidelines, value.checks)
        if (missing.length && !lastTurn) return { accepted: false, reason: `Checks must name every required rule ID. Add a check for each of these, with how it applies or evidence that it does not, then submit again: ${missing.join(', ')}` }
        const turnsLeft = steps - turn - 1
        if (value.gaps.length && !gapsRefused && turnsLeft >= 2) {
          gapsRefused = true
          return { accepted: false, reason: researchGapsRefusal(value.gaps, turnsLeft, guidelineTools) }
        }
        submitted = value
        return { accepted: true }
      }
      const tools: ToolSet = { ...repo.tools, ...readTools, submit_research: tool({ description: 'Finish after gathering concrete repository and guideline evidence.', inputSchema: researchSchema, execute: submit }) }
      // Research that replies without submitting while turns remain is sent back to keep reading,
      // told how many turns it has left. Only its last turn is forced to submit what it has.
      let messages: ModelMessage[] = [{ role: 'user', content: prompt }]
      let used = 0
      while (!submitted && steps - used > 1 && !signal.aborted) {
        const remaining = steps - used
        const first = used === 0
        const result = await generateText({ model: gateway(models.research), system: researchSystemWithRule, ...(first ? { prompt } : { messages }), tools, abortSignal: signal, maxRetries: 0, maxOutputTokens: 7000, reasoning: 'low', stopWhen: [stepCountIs(remaining - 1), () => submitted !== undefined], prepareStep: ({ stepNumber }) => { turn = used + stepNumber; return first && stepNumber === 0 ? { activeTools: Object.keys(tools).filter((name) => name !== 'submit_research'), toolChoice: 'required' as const } : {} }, ...hooks })
        used += Math.max(1, result.steps?.length ?? 1)
        messages = [...messages, ...(result.responseMessages ?? [])]
        if (!submitted) messages.push({ role: 'user', content: researchContinue(steps - used) })
      }
      lastTurn = true
      if (!submitted && !signal.aborted) await generateText({ model: gateway(models.research), system: researchSystemWithRule, messages: [...messages.slice(0, -1), { role: 'user', content: 'Your turns are used up. Submit the evidence you gathered with submit_research now. Cite only files and lines you actually read; list anything you did not read as a gap.' }], tools: { submit_research: tools.submit_research! }, toolChoice: { type: 'tool', toolName: 'submit_research' }, abortSignal: signal, maxRetries: 0, maxOutputTokens: 7000, reasoning: 'low', ...hooks })
      if (!submitted) throw new Error('Research did not submit evidence within its turn budget')
      return withExplorations(researchSchema.parse(submitted), explorations)
    })
    // NOM-79 speed: planning no longer reads every linked guideline page in full; the guidelines section names them,
    // research's checks carry what applies, and the read tool stays available for a page a task depends on.
    const planned = planFocus(spec, [...(handoff.exploration?.touches ?? []), ...(research?.touches ?? []).map((touch) => touch.path)])
    if (research && tier === 'xs' && !options.signal?.aborted) {
      options.progress?.('planning-lite')
      const lite = litePrompt({ prepared, handoff, research, guidelinesSource: 'the read_guideline tool', answers })
      plan = await trace.invoke({ phase: 'planning-lite', model: models.planning, prompt: lite }, async (signal, hooks) => {
        const output = await structuredWithTools({ model: gateway(models.planning), system: planningSystem, prompt: `${lite}\n\n${CLOUD_RESEARCH_TOOLS}`, schema: litePlanSchema, tools: { ...repo.tools, ...readTools }, maxSteps: PLANNING_MAX_STEPS, maxOutputTokens: 12_000, reasoning: 'low', submitName: 'submit_plan', abortSignal: signal, ...hooks })
        return litePlanToPlan(litePlanSchema.parse(output), new Set([...repo.files.keys(), ...repo.tracked]))
      })
    }
    if (research && tier !== 'xs' && !options.signal?.aborted) {
      options.progress?.('planning')
      const planningContext = planContext(prepared, { source: 'index', rules: planningRules(guidelines, research), focus: planned })
      const prompt = planningPrompt(planningContext, research, planningInstructions, pages, answers, guidelines)
      // Planning reads too (KIT-54): the repository, the guideline topics and Notion, for a fact research left out, then submits the plan.
      const planningTools: ToolSet = { ...repo.tools, ...readTools }
      const draftPlan = (phase: string, prompt: string) => trace.invoke({ phase, model: models.planning, prompt }, async (signal, hooks) => {
        const output = await structuredWithTools({ model: gateway(models.planning), system: planningSystem, prompt: `${prompt}\n\n${CLOUD_RESEARCH_TOOLS}`, schema: planSchema, tools: planningTools, maxSteps: PLANNING_MAX_STEPS, maxOutputTokens: 24_000, reasoning: 'medium', submitName: 'submit_plan', abortSignal: signal, ...hooks })
        return planSchema.parse(output)
      })
      plan = await draftPlan('planning', prompt)
      // Correction passes: hand the plan back with the checks it failed. Keep a revision only when
      // it fails fewer of them, and stop at the first one that does not improve.
      for (let round = 1; plan && round <= repairRoundsFor(tier) && !options.signal?.aborted; round++) {
        const issues = planIssues({ spec, guidelines, repo, research, plan, tier })
        if (!issues.length) break
        options.progress?.(`repair-${round}`)
        const before = plan
        const fix = repairPrompt(repairContext(prepared, issues), research, before, issues, repairInstructions, pages, answers)
        // A correction pass submits only what it changes (planPatchSchema), merged into the plan here.
        const patch = await trace.invoke({ phase: `repair-${round}`, model: models.planning, prompt: fix }, async (signal, hooks) => {
          const output = await structuredWithTools({ model: gateway(models.planning), system: planningSystem, prompt: `${fix}\n\n${CLOUD_RESEARCH_TOOLS}`, schema: planPatchSchema, tools: planningTools, maxSteps: PLANNING_MAX_STEPS, maxOutputTokens: 24_000, reasoning: 'medium', submitName: 'submit_plan', abortSignal: signal, ...hooks })
          return applyRepairPatch(before, planPatchSchema.parse(output))
        })
        const revised = patch
        if (!revised || planIssues({ spec, guidelines, repo, research, plan: revised, tier }).length >= issues.length) break
        plan = revised
      }
      const missing = plan ? uncoveredRules(guidelines, [...research.checks, ...plan.checks]) : []
      if (plan && missing.length && !options.signal?.aborted) {
        options.progress?.('rule-checks')
        const ask = ruleChecksPrompt(planContext(prepared, { source: 'index', rules: missing, focus: planned }), research, plan, missing, pages)
        const answer = await trace.invoke({ phase: 'rule-checks', model: models.planning, prompt: ask }, async (signal, hooks) => {
          const output = await structuredWithTools({ model: gateway(models.planning), system: planningSystem, prompt: `${ask}\n\n${CLOUD_RESEARCH_TOOLS}`, schema: ruleChecksSchema, tools: planningTools, maxSteps: PLANNING_MAX_STEPS, maxOutputTokens: 6000, reasoning: 'low', submitName: 'submit_checks', abortSignal: signal, ...hooks })
          return ruleChecksSchema.parse(output)
        })
        if (answer) plan = withRuleChecks(plan, answer.checks, missing)
      }
    }
    const { status, problems, openGaps, decisions } = assessPlan({ spec, guidelines, repo, research, plan, phaseErrors: trace.phases.filter((phase) => !phase.phase.startsWith('explore-')), uiRequired, reads: mcp.reads, cancelled: options.signal?.aborted === true, answers, takeRecommended: input.takeRecommended ?? false, tier })
    const runStatus: RunStatus = status
    const reviewMs = Date.now() - started - prepareMs
    const exportStarted = Date.now()
    const files: Record<string, string> = {
      ...planReportFiles({ prepared, specPath: input.specPath, repoPath: input.repoPath, research, plan, status, problems, decisions }),
      'trace/calls.json': JSON.stringify({ system: { research: researchSystem, planning: system }, models, calls: trace.calls }, null, 2),
      'trace/usage.json': JSON.stringify({ scope: 'Direct planner calls only; excludes eve routing and guideline loading before entry.', turns: trace.turns }, null, 2),
    }
    let totalMs = 0
    let reportedCostUsd = 0
    await writeArtifacts(dir, files, () => {
      totalMs = Date.now() - started
      const exportMs = Date.now() - exportStarted
      const analysis = runAnalysis(trace.turns, trace.phases, { prepareMs, reviewMs, exportMs, totalMs, status })
      reportedCostUsd = analysis.reportedCostUsd
      // One sentence for a non-ready status: the open decision count and the decisions file for
      // needs-author, the first problem otherwise (F4, F18); reasonCode is always null here, the
      // planner has no sub-cases of its own.
      const openCount = openDecisions(decisions).length
      const reason = runStatus === 'ready' ? null
        : runStatus === 'needs-author' ? `${openCount} decision${openCount === 1 ? '' : 's'} open: ${join(dir, 'trace', 'decisions.md')}`
          : (problems[0] ?? null)
      const reasonCode = null
      return { 'run-analysis.md': `${analysis.markdown}\n\n${tierLine(sized)}\n\n${mapReport}\n`, 'trace/review.json': JSON.stringify({ status: runStatus, sizeTier: sized, reason, reasonCode, problems, openGaps, decisions, input, repoCommit: repo.commit, repoDirty: repo.dirty, codebaseMap: mapReport, reviewFacts: { included: facts.included, reason: facts.reason }, models, phases: trace.phases, mcp: mcp.sources, mcpReads: mcp.reads, prepareMs, reviewMs, exportMs, totalMs, reportedCostUsd }, null, 2) }
    }, { placeholders: PLAN_EXPORT_PLACEHOLDERS })
    return { status, dir, problems, openGaps, decisions, prepareMs, reviewMs, totalMs, reportedCostUsd, sizeTier: tier }
  } finally { await mcp.close() }
}
