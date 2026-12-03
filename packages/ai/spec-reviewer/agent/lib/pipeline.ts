import { SETTLED_DECISIONS_RULE, applyAnswers, normalizeQuestion, openDecisions, parseDecisionsList, takeRecommendedGuarded, type Answer, type DecisionRecord, type DecisionsListItem } from '@aspiralabs/ai/common/lib/decisions'
import { renderCompactPacket } from '@aspiralabs/ai/common/lib/packet'
import { pruneTerms } from '@aspiralabs/ai/common/lib/session-prompt'
import type { RiskKind, SizeTier } from '@aspiralabs/ai/common/lib/size-tier'
import { applyEdits, openGapsOf, checkContract, checkedRuleIds, criticInstructions, criticLensRules, criticSchema, lenses, lensRules, reviewSchema, reviewSeats, ruleIds, synthesisSchema, validateReview, type Critic, type Finding, type Review, type ReviewSeats, type Synthesis, type Lens } from './review.ts'

/**
 * `attempt` 2 is the one send-back of a phase whose output broke a rule the run checks (SCOOP-7): the prompt carries the refused output and its problems. `attempt` 3 asks a review phase once more for only the assigned rules it still has no checks row for (KIT-81).
 * `attempt` 4 (NOM-79 round 2) asks the S critic to reconcile every finding when the parallel seats' own reconciliations do not merge.
 * `reconciles`: the phase answers with the critic's schema (reviewSchema plus edits and dispositions): the S lens that runs beside the critic and reconciles its own findings.
 */
export type Request = { phase: string; prompt: string; signal: AbortSignal; attempt?: number; reconciles?: boolean }
export type Call = (request: Request) => Promise<unknown>
/** `answers`: what the author ticked in the previous run's trace/decisions.md; a matching open decision is recorded as theirs. `takeRecommended`: every decision still open is taken as the agent's recommended option instead of waiting on the author (F10). */
export type Input = {
  spec: string; guidelines: string; context: string; uiRequired: boolean; answers?: Answer[]; takeRecommended?: boolean
  /** The size tier (NOM-79): which seats run (reviewSeats). Absent: the full path, as before tiers. */
  tier?: SizeTier
  /** The risk areas explore flagged: they pick the m lenses and turn on the critic's safety check. */
  risks?: RiskKind[]
  /** The idea the spec was written from: the critic traces every Feature to it. */
  idea?: string
  /**
   * The compact packet's sources (NOM-79). Given, every review phase gets the compact packet (the
   * groomed decisions, explore facts, the touched areas' paths and only its own rules' guideline text)
   * instead of the full REQUIRED GUIDELINES, and `readContext` (the phase that reads first: research,
   * critic) or `indexContext` (phases that build on it: the lenses) instead of `context`.
   */
  compact?: { decisions: string[]; facts: string[]; files: string[]; areas: string[]; guidelinesSource?: string; readContext: string; indexContext: string
    /** XS/S (NOM-79 round 2): the touched files; the packet lists them and their siblings instead of every path under the areas. */
    touches?: string[]
    /** --local (NOM-79 round 2): a block the prompt already carries is not sent twice (the groomed decisions the spec copied), and the critic's idea keeps only the Terms the spec uses. */
    lean?: boolean
  }
}

/** The idea's groomed decision items that the spec carries verbatim, all of them, or null when one is missing. */
const decisionsInSpec = (spec: string, decisions: readonly string[]): boolean => decisions.length > 0 && decisions.every((line) => spec.includes(line.trim()))

/**
 * The idea as the critic reads it with a lean packet (NOM-79 round 2): the Terms the spec does not use
 * are left out, and the groomed ### Decisions items are named instead of repeated when the spec's
 * ## Decisions carries every one of them verbatim.
 */
export function leanIdea(idea: string, spec: string, decisions: readonly string[]): string {
  let text = pruneTerms(idea, spec)
  if (decisionsInSpec(spec, decisions)) {
    for (const line of decisions) text = text.includes(`${line}\n`) ? text.replace(`${line}\n`, '') : text.replace(line, '')
    text = text.replace(/^### Decisions[ \t]*\n\s*/m, `### Decisions\n\n(${decisions.length} item${decisions.length === 1 ? '' : 's'}, verbatim in the spec's ## Decisions above.)\n\n`)
  }
  return text.replace(/\n{3,}/g, '\n\n')
}

/** The body of the spec's `## Decisions` section, up to the next heading of level 2 or shallower; empty when there is none. */
function decisionsSectionOf(spec: string): string {
  const match = spec.match(/^## Decisions[ \t]*$([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m)
  return match?.[1] ?? ''
}

/** An author decision the reconciliation raised again although the spec's `## Decisions` already settles it. */
export type SettledByAuthor = { findingId: string; question: string; settledBy: string }

/**
 * The decisions the reconciliation left to the author, as review.json records them. An author
 * disposition that asks what the spec's `## Decisions` already settled (same normalized question
 * as a Q item, or a D item's title) is dropped and recorded in settledByAuthor instead.
 */
export function authorDecisionsOf(spec: string, synthesis: Synthesis | null, answers: Answer[] = []): { decisions: DecisionRecord[]; settledByAuthor: SettledByAuthor[]; unparsedDecisionItems: string[] } {
  const { items, unparsed } = parseDecisionsList(decisionsSectionOf(spec))
  const settledText = (item: DecisionsListItem): string | undefined => item.question ?? item.title
  const settled = new Map(items.flatMap((item) => {
    const text = settledText(item)
    return text === undefined ? [] : [[normalizeQuestion(text), item.id] as const]
  }))
  const settledByAuthor: SettledByAuthor[] = []
  const open: DecisionRecord[] = []
  for (const d of synthesis?.dispositions ?? []) {
    if (d.status !== 'author' || !d.decision) continue
    const settledBy = settled.get(normalizeQuestion(d.decision.question))
    if (settledBy === undefined) open.push({ ...d.decision, id: d.findingId, decidedBy: 'open', answer: null })
    else settledByAuthor.push({ findingId: d.findingId, question: d.decision.question, settledBy })
  }
  return { decisions: applyAnswers(open, answers), settledByAuthor, unparsedDecisionItems: unparsed }
}

const rev = (n: number) => `REV-${String(n).padStart(3, '0')}`

/**
 * The rules a phase must report a checks row for: a lens its assigned rules, research every rule no
 * running lens owns, the critic REV-001 and its lens rules (criticLensRules); only rules the guidelines
 * hold. `seats` (NOM-79): the seats this tier runs; absent, every lens runs, as before tiers.
 */
export function assignedRules(phase: string, guidelines: string, seats?: ReviewSeats, critic: { risky?: boolean; uiRequired?: boolean } = {}): string[] {
  const present = ruleIds(guidelines)
  const running = seats?.lenses ?? (Object.keys(lensRules) as Lens[])
  if (phase in lensRules) return running.includes(phase as Lens) ? lensRules[phase as Lens].map(rev).filter((id) => present.includes(id)) : []
  if (phase === 'critic') {
    const owned = new Set(running.flatMap((lens) => lensRules[lens]).map(rev))
    return [rev(1), ...criticLensRules(critic).map(rev)].filter((id) => present.includes(id) && !owned.has(id))
  }
  const owned = new Set(running.flatMap((lens) => lensRules[lens]).map(rev))
  return phase === 'research' ? present.filter((id) => !owned.has(id)) : []
}

/** The assigned rules a review's checks rows leave out. */
export function missingRules(phase: string, guidelines: string, output: Review, seats?: ReviewSeats, critic: { risky?: boolean; uiRequired?: boolean } = {}): string[] {
  const checked = new Set(output.checks.flatMap((c) => checkedRuleIds(c.rule)))
  return assignedRules(phase, guidelines, seats, critic).filter((id) => !checked.has(id))
}

/** The assigned rules a review's checks rows leave out, as the problem a send-back names. */
export function coverageProblems(phase: string, guidelines: string, output: Review, seats?: ReviewSeats, critic: { risky?: boolean; uiRequired?: boolean } = {}): string[] {
  const missing = missingRules(phase, guidelines, output, seats, critic)
  return missing.length ? [`No checks row for assigned rule${missing.length === 1 ? '' : 's'} ${missing.join(', ')}: report one checks row per assigned rule, with the evidence or a reasoned not-applicable.`] : []
}

/**
 * The code-generated checks rows for the rules no seat of this tier runs (NOM-79): each is recorded as
 * `n/a by tier`, naming the seat that owns it on a bigger tier, so `Uncovered guideline` only fires for
 * a rule a running seat was assigned and left out.
 */
export function tierChecks(guidelines: string, tier: SizeTier, covered: ReadonlySet<string>): { rule: string; evidence: string }[] {
  const owner = new Map<string, string>(Object.entries(lensRules).flatMap(([lens, numbers]) => numbers.map((n) => [rev(n), `the ${lens} lens`] as const)))
  return ruleIds(guidelines).filter((id) => !covered.has(id)).map((id) => ({ rule: id, evidence: `n/a by tier: a ${tier.toUpperCase()} change runs ${tier === 'xs' || tier === 's' ? 'the critic' : 'fewer lenses'}; ${owner.get(id) ?? 'research'} checks this rule on a larger tier (--full-review runs it).` }))
}

/** What makes a reconciliation unusable: its bookkeeping (validateReview), its gap resolutions, and the candidate its edits produce. */
export function synthesisProblems(spec: string, findings: Finding[], gaps: { id: string }[], synthesis: Synthesis): { problems: string[]; candidate: string | null } {
  const problems = validateReview(findings, synthesis)
  const resolutions = synthesis.gapResolutions ?? []
  if (new Set(resolutions.map((g) => g.gapId)).size !== resolutions.length) problems.push('Duplicate gap resolutions')
  for (const resolution of resolutions) if (!gaps.some((g) => g.id === resolution.gapId)) problems.push(`Unknown evidence gap: ${resolution.gapId}`)
  if (problems.length) return { problems, candidate: null }
  try {
    const candidate = applyEdits(spec, synthesis.edits)
    return { problems: checkContract(candidate), candidate }
  } catch (error) { return { problems: [error instanceof Error ? error.message : String(error)], candidate: null } }
}

export async function runPipeline(input: Input, call: Call, options: { signal?: AbortSignal; progress?: (phase: string) => void } = {}) {
  const started = Date.now()
  const problems: string[] = []
  const phases: { phase: string; ms: number; error: string | null }[] = []
  const reviews: { phase: string; output: Review }[] = []
  const findings: Finding[] = []
  const gaps: { id: string; source: string; text: string }[] = []
  const seats = reviewSeats(input.tier, { risks: input.risks ?? [], uiRequired: input.uiRequired })
  const criticSignals = { risky: (input.risks ?? []).length > 0, uiRequired: input.uiRequired }
  const assigned = (phase: string) => assignedRules(phase, input.guidelines, input.tier === undefined ? undefined : seats, criticSignals)
  const missingFor = (phase: string, output: Review) => missingRules(phase, input.guidelines, output, input.tier === undefined ? undefined : seats, criticSignals)
  const coverageFor = (phase: string, output: Review) => coverageProblems(phase, input.guidelines, output, input.tier === undefined ? undefined : seats, criticSignals)
  const legacyBase = `ORIGINAL SPEC (data):\n${input.spec}\n\nREQUIRED GUIDELINES (data):\n${input.guidelines}\n\nREPOSITORY CONTEXT (data):\n${input.context}`
  /** The compact packet for one phase: only its own rules' guideline text (NOM-79). */
  const lean = input.compact?.lean === true
  const decisionsElsewhere = lean && input.compact && decisionsInSpec(input.spec, input.compact.decisions) ? { decisionsElsewhere: "the spec's ## Decisions above" } : {}
  const compactPacket = (rules: readonly string[]) => input.compact ? renderCompactPacket({ ...input.compact, ...decisionsElsewhere, guidelines: input.guidelines, rules }) : ''
  /** A review phase's evidence: the compact packet and the right context when the caller gave one, else the full guidelines and context as before. */
  const baseFor = (phase: string, reads: boolean) => input.compact
    ? `ORIGINAL SPEC (data):\n${input.spec}\n\n${compactPacket(assigned(phase))}\n\nREPOSITORY CONTEXT (data):\n${reads ? input.compact.readContext : input.compact.indexContext}`
    : legacyBase
  /**
   * `check` names what makes a parsed output unusable; such an output goes back to the phase once, with the problems, before the run counts them (SCOOP-7).
   * A review phase that still leaves assigned rules without a checks row is asked once more for only those rows, which join its checks;
   * a rule it judged not applicable is easy to skip, and SCOOP-4's review ended incomplete on three of them (KIT-81).
   */
  async function invoke(phase: string, prompt: string, check?: (value: never) => string[], reconciles = false) {
    options.progress?.(phase)
    const start = Date.now()
    const signal = options.signal ?? new AbortController().signal
    let onAbort: (() => void) | undefined
    try {
      signal.throwIfAborted()
      // Race guarantees completion even if a transport ignores cancellation; signal also
      // cancels real provider/MCP requests. No background model retries are scheduled.
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      const parse = (value: unknown) => (phase === 'synthesis' ? synthesisSchema.parse(value) : phase === 'critic' || reconciles ? criticSchema.parse(value) : reviewSchema.parse(value))
      const flag = reconciles ? { reconciles: true } : {}
      let parsed = parse(await Promise.race([call({ phase, prompt, signal, ...flag }), aborted]))
      const refused = check?.(parsed as never) ?? []
      if (refused.length) {
        const again = `${prompt}\n\nYOUR PREVIOUS OUTPUT WAS SENT BACK (data):\n${JSON.stringify(parsed)}\n\nIt has these problems:\n${refused.map((p) => `- ${p}`).join('\n')}\n\nReturn the whole output again with only these problems fixed; keep everything else as it was.`
        parsed = parse(await Promise.race([call({ phase, prompt: again, signal, attempt: 2, ...flag }), aborted]))
      }
      const missing = phase === 'synthesis' ? [] : missingFor(phase, parsed as Review)
      if (missing.length) {
        const only = `${prompt}\n\nYOUR OUTPUT HAS NO CHECKS ROW FOR: ${missing.join(', ')}.\n\nReturn checks rows for only these rules, one row per rule naming it: the evidence, or a one-line reason it does not apply to this spec. A rule that does not apply still needs its own row. Return facts, findings, uiEvidence and gaps as [].`
        const extra = reviewSchema.parse(await Promise.race([call({ phase, prompt: only, signal, attempt: 3, ...flag }), aborted]))
        const output = parsed as Review
        parsed = { ...output, checks: [...output.checks, ...extra.checks.filter((c) => checkedRuleIds(c.rule).some((id) => missing.includes(id)))] }
      }
      phases.push({ phase, ms: Date.now() - start, error: null })
      return parsed
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      problems.push(`${phase}: ${message}`)
      phases.push({ phase, ms: Date.now() - start, error: message })
      return null
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }
  function collect(phase: string, prefix: string, output: Review) {
    reviews.push({ phase, output })
    output.findings.forEach((finding, i) => findings.push({ ...finding, id: `${prefix}${i + 1}` }))
    for (const text of output.gaps) gaps.push({ id: `G${gaps.length + 1}`, source: phase, text })
  }
  const initial = !seats.research ? null : await invoke('research', `${baseFor('research', true)}\n\n${SETTLED_DECISIONS_RULE}\n\nResearch and raise the initial findings from the supplied source packet and repository instructions. When this phase has tools, use them to check a fact the packet lacks (the repository, a Notion page or database the guidelines point to, public documentation) before raising a gap; without tools, record the gap for the specialists, who have them. Do not raise a gap merely because UI docs or specialist-owned checks await that phase; record concrete repository uncertainties for the relevant specialists. Check whether observed bounds on the CURRENT producer contradict the intended complete list, even if a new endpoint is proposed. Raise the cap and the required over-cap completeness outcome explicitly when applicable. Your formal check is REV-001 plus any rules not covered by the specialist lenses. Checks require concrete evidence or a reasoned not-applicable statement. The specialist audit will finish the detailed rule coverage. Preserve high-value facts for specialists: call paths, prerequisites, all consumers, state fields/transitions, auth siblings, shared component callers and gotchas. Return compact facts and findings; no essay or files. Identify broken/missing acceptance contract as a finding.`, (output: Review) => coverageFor('research', output)) as Review | null
  if (initial) collect('research', 'R', initial)
  const initialEvidence = JSON.stringify({ facts: initial?.facts, checks: initial?.checks, gaps: initial?.gaps, findings })
  // S (NOM-79 round 2): the lens and the critic only review the draft, so they run side by side, and the
  // lens reconciles its own findings; code merges the two reconciliations, and only when they do not
  // merge is the critic asked to reconcile everything (attempt 4).
  const parallel = seats.critic && seats.lenses.length > 0 && input.tier === 's'
  const tier = input.tier ?? 'xs'
  const ownOf = (prefix: string, output: Review): Finding[] => output.findings.map((finding, i) => ({ ...finding, id: `${prefix}${i + 1}` }))
  const ideaText = (): string => {
    if (!input.idea?.trim()) return ''
    const text = lean && input.compact ? leanIdea(input.idea, input.spec, input.compact.decisions) : input.idea
    return `\n\nIDEA (data; the groomed idea every Feature traces to):\n${text}`
  }
  const criticPrompt = (record: string, lensRan: boolean, beside: string) => `${baseFor('critic', true)}${ideaText()}\n\nRISK: ${(input.risks ?? []).join(', ') || 'none flagged'}${record}\n\n${SETTLED_DECISIONS_RULE}\n\n${criticInstructions({ tier, assigned: assigned('critic'), risky: criticSignals.risky, uiRequired: input.uiRequired, lensRan })}${beside}`
  const criticCheck = (known: Finding[], knownGaps: { id: string }[]) => (output: Critic) => [...synthesisProblems(input.spec, [...known, ...ownOf('C', output)], knownGaps, output).problems, ...coverageFor('critic', output)]
  let critic: Critic | null = null
  const lensSyntheses: Synthesis[] = []
  if (!options.signal?.aborted) {
    // Each lens keeps its place in the full lens order for its finding ids (S4- is always behavior), whichever lenses the tier runs.
    const running = Object.entries(lenses).map(([lens, scope], index) => ({ lens, scope, index })).filter(({ lens }) => seats.lenses.includes(lens as Lens))
    const evidenceBlock = seats.research ? `INITIAL RESEARCH:\n${initialEvidence}` : parallel ? 'INITIAL RESEARCH: none at this size tier; the critic reviews the same draft beside you.' : 'INITIAL RESEARCH: none at this size tier; the critic reconciles after you.'
    const ownReconcile = (prefix: string) => `\n\nRECONCILE YOUR OWN FINDINGS: the critic reviews this draft beside you and reconciles only its own, so you reconcile yours. Your findings are numbered ${prefix}1, ${prefix}2, ... in the order you list them. Give each one a disposition: applied with editIds, rejected with counter-evidence, duplicate of one of your applied or author findings, or author with a decision for a real product choice (addsScope true when its recommended option adds behavior the idea did not ask for). Edits are exact, non-overlapping before/after replacements against ORIGINAL SPEC, each referenced by an applied finding, and stay inside your lens. Leave gapResolutions and unlinkedFeatures empty.`
    const lensPrompt = (lens: string, scope: string, index: number) => `${baseFor(lens, !seats.research)}\n\n${evidenceBlock}\n\n${SETTLED_DECISIONS_RULE}\n\nYour independent lens: ${scope}\nAssigned formal rules: ${lensRules[lens as Lens].map(rev).join(', ')}. Report one checks row per assigned rule present in the guidelines; a rule that does not apply to this spec still needs its own row, with a one-line reason it does not apply. Run your assigned checks deeply; other reviewers own the other rules. Verify relevant initial findings AND search for omissions independently. After your assigned checks, close the initial research's gaps that fall in your lens and that your tools can reach (a repository file, a Notion page or database, public documentation when you have a web tool): record what you found in facts, naming the source. Leave the rest open; an open gap goes to the approver and is never a failure, so spend no tool round chasing one outside your lens. Do not repeat an initial finding unless your correction adds a missing constraint or contradicts it; confirmations belong in checks. Only raise gaps for missing evidence in your OWN assigned checks, not work owned by another lens. Missing future implementation is not a gap when its prerequisite spec states it is unshipped; instead raise the sequencing issue as a finding. Keep the full original spec in view. ${parallel ? 'Do not rewrite unrelated prose.' : 'Do not rewrite or mediate.'} Return compact structured findings, checks, facts, gaps and UI evidence.${parallel ? ownReconcile(`S${index + 1}-`) : ''}`
    const lensCheck = (lens: string, index: number) => (output: Review) => [...(parallel ? synthesisProblems(input.spec, ownOf(`S${index + 1}-`, output), [], output as Critic).problems : []), ...coverageFor(lens, output)]
    const lensRuns = Promise.all(running.map(async ({ lens, scope, index }) => ({ lens, index, output: await invoke(lens, lensPrompt(lens, scope, index), lensCheck(lens, index), parallel) as Review | null })))
    const beside = parallel ? `\nA ${running.map(({ lens }) => lens).join(' and ')} specialist reviews the same draft beside you and reconciles its own findings: stay out of its lens; code merges your edits with its edits.` : ''
    const criticRun = parallel && !options.signal?.aborted ? invoke('critic', criticPrompt('', false, beside), criticCheck([], [])) as Promise<Critic | null> : Promise.resolve(null)
    const [outputs, parallelCritic] = await Promise.all([lensRuns, criticRun])
    outputs.forEach(({ lens, index, output }) => {
      if (!output) return
      collect(lens, `S${index + 1}-`, output)
      // The lens's own reconciliation: its edit ids are prefixed with the lens, so they never collide with the critic's.
      if (parallel) {
        const own = output as Critic
        const rename = (id: string) => `${lens}:${id}`
        lensSyntheses.push({ edits: own.edits.map((edit) => ({ ...edit, id: rename(edit.id) })), gapResolutions: [], dispositions: own.dispositions.map((d) => ({ ...d, editIds: d.editIds.map(rename) })) })
      }
    })
    if (parallel) {
      critic = parallelCritic
      if (critic) collect('critic', 'C', critic)
    }
  }
  // XS, and S when the lens did not run beside it (NOM-79): one critic reviews and reconciles in one
  // phase. Its output is split into a review (findings C1, C2, ...) and a synthesis, so everything
  // after reads it as the full path's.
  if (seats.critic && !parallel && !options.signal?.aborted) {
    const record = findings.length || gaps.length ? `\n\nREVIEW RECORD:\n${JSON.stringify({ findings, reviews: reviews.map(({ phase, output }) => ({ phase, facts: output.facts, checks: output.checks, uiEvidence: output.uiEvidence })), gaps })}` : ''
    critic = await invoke('critic', criticPrompt(record, seats.lenses.length > 0, ''), criticCheck([...findings], [...gaps])) as Critic | null
    if (critic) collect('critic', 'C', critic)
  }
  // The parallel seats' reconciliations, merged; when they do not merge (an overlapping edit, a finding
  // left without a disposition), the critic reconciles every finding once, with the lens's edits as proposals.
  let merged: Synthesis | null = null
  if (parallel && critic) {
    const candidate: Synthesis = { edits: [...critic.edits, ...lensSyntheses.flatMap((own) => own.edits)], gapResolutions: critic.gapResolutions, dispositions: [...critic.dispositions, ...lensSyntheses.flatMap((own) => own.dispositions)] }
    const conflicts = synthesisProblems(input.spec, findings, gaps, candidate).problems
    merged = candidate
    if (conflicts.length && !options.signal?.aborted) {
      const record = `\n\nREVIEW RECORD:\n${JSON.stringify({ findings, reviews: reviews.map(({ phase, output }) => ({ phase, facts: output.facts, checks: output.checks, uiEvidence: output.uiEvidence })), gaps, proposedEdits: candidate.edits, proposedDispositions: candidate.dispositions })}`
      const prompt = `${criticPrompt(record, true, '')}\n\nTHE SEATS' OWN RECONCILIATIONS DO NOT MERGE:\n${conflicts.map((p) => `- ${p}`).join('\n')}\n\nReconcile EVERY finding id in the REVIEW RECORD now (yours and the specialist's): return edits and dispositions for all of them, starting from the proposed ones, with these problems fixed. Return findings, checks, facts, uiEvidence and gaps as []; they are already recorded.`
      try {
        const signal = options.signal ?? new AbortController().signal
        const again = criticSchema.parse(await call({ phase: 'critic', prompt, signal, attempt: 4 }))
        merged = { edits: again.edits, gapResolutions: again.gapResolutions, dispositions: again.dispositions }
        phases.push({ phase: 'critic:merge', ms: 0, error: null })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        problems.push(`critic: ${message}`)
        phases.push({ phase: 'critic:merge', ms: 0, error: message })
        merged = null
      }
    }
  }
  // The rules no seat of this tier runs are recorded, by code, as not applicable by tier.
  if (input.tier !== undefined && (seats.critic || !seats.research)) {
    const covered = new Set(reviews.flatMap((r) => r.output.checks.flatMap((c) => checkedRuleIds(c.rule))))
    const rows = tierChecks(input.guidelines, input.tier, new Set([...covered, ...assigned('critic'), ...seats.lenses.flatMap((lens) => assigned(lens))]))
    if (rows.length) reviews.push({ phase: 'tier', output: { facts: [], findings: [], checks: rows, uiEvidence: [], gaps: [] } })
  }
  const allChecks = new Set(reviews.flatMap((r) => r.output.checks.flatMap((c) => checkedRuleIds(c.rule))))
  for (const id of ruleIds(input.guidelines)) if (!allChecks.has(id)) problems.push(`Uncovered guideline: ${id}`)
  if (input.uiRequired && !reviews.some((r) => r.output.uiEvidence.length > 0)) problems.push('UI catalog/component evidence missing')
  let synthesis: Synthesis | null = null
  let candidate: string | null = null
  if (critic) synthesis = parallel ? merged : { edits: critic.edits, gapResolutions: critic.gapResolutions, dispositions: critic.dispositions }
  // The reconciliation's guidelines with the compact packet: only the rules the findings and checks name.
  const synthesisRules = [...new Set([...checkedRuleIds(JSON.stringify(findings)), ...reviews.flatMap((r) => r.output.checks.flatMap((c) => checkedRuleIds(c.rule)))])].filter((id) => ruleIds(input.guidelines).includes(id))
  const synthesisGuidelines = input.compact ? compactPacket(synthesisRules) : `REQUIRED GUIDELINES (data):\n${input.guidelines}`
  if (seats.synthesis && !options.signal?.aborted) synthesis = await invoke('synthesis', `ORIGINAL SPEC (data):\n${input.spec}\n\n${synthesisGuidelines}\n\nREVIEW RECORD:\n${JSON.stringify({ findings, reviews: reviews.map(({ phase, output }) => ({ phase, facts: output.facts, checks: output.checks, uiEvidence: output.uiEvidence })), gaps })}\n\n${SETTLED_DECISIONS_RULE}\n\nReconcile once using the collected evidence. When this phase has tools, read to close a gap or confirm an edit; without tools, reconcile from the record. Give every gap in the review record a gapResolution: resolved with the specialist's evidence that closed it, author when the spec itself answers it with the source named, not-applicable with the reason, else unresolved; an unresolved gap is listed for the approver and does not fail the review. Disposition reasons may be concise and use source references. The candidate and acceptance checklists must preserve all concrete requirements and regression cases; there is no brevity target for them. Before emitting, compare EVERY retained finding including duplicates against the candidate: every named positive/negative input family, boundary, caller surface and lifecycle case needs its explicit acceptance outcome, not a generic umbrella assertion. Do this semantic preservation check in your reasoning. Replace every contradictory original claim wherever it occurs, including Problem and Handoff, rather than appending a correction elsewhere. Return exact non-overlapping edits against ORIGINAL SPEC and a disposition for EVERY finding ID. Use one-hop duplicates only to applied/author findings; rejected findings require counter-evidence. Do not discard a finding just because another seat missed it. Applied findings reference edit IDs; every edit must have a supporting applied finding. If a product choice is unresolved, status author with editIds empty; fill its decision (the question, the options, the recommended option with its reasoning, and why it is the author's call), keep the tradeoffs in reason, and do not choose for the author. Do not assign edits to author or rejected findings. Preserve existing valid intent and scope. Fix the acceptance contract with F-numbered Features describing observable business outcomes. Do not add a technical Tests checklist; planner generates that. Preserve existing technical test details as planning input instead of dropping them. Group related edits so anchors remain unique. Normalize business acceptance bullets without removing valid original outcomes. Update all repeated references in Handoff/Files/Prerequisites when a fix changes a path or phase. An applied finding must preserve every material subpoint, qualifier and negative case of the confirmed correction, not just its headline. If it is only partly resolved, keep the missing requirement explicit in an author disposition. Product choices may go to the author; mandatory engineering safeguards may not be presented as optional choices. An author disposition must restate the full set of business requirements and observable outcomes that must survive the decision, including entitlement UI states and failure behavior when raised, not just the choice name. Do not condense a multi-part author finding into a partial reminder. Do not invent rollout thresholds or schema enum values. Avoid rewriting unrelated prose. For EVERY G-numbered evidence gap return a gapResolutions entry. Resolve it only if another reviewer supplies the missing evidence; cite that evidence. Status author when the ORIGINAL SPEC itself answers the gap with the source named (a document title, a URL, an execution or file id) and the fact quoted: the author verified it where this review cannot (the web, Notion, a cloud account); evidence is the spec's own words with that source, and the answer is kept in the candidate. Not-applicable requires a specific reason (for example a future dependency with known unshipped status or an author choice already retained). An unresolved gap and an author-resolved gap are both listed for the human who approves the spec; never mark a gap resolved on thin evidence to clear it. No transcript or extra prose.`, (output: Synthesis) => synthesisProblems(input.spec, findings, gaps, output).problems) as Synthesis | null
  if (synthesis) {
    const checked = synthesisProblems(input.spec, findings, gaps, synthesis)
    problems.push(...checked.problems)
    candidate = checked.candidate
  }
  // Open gaps are for the approver, never a problem (KIT-53): SIFT-8's spec step ended incomplete on eight unverified facts after 27 minutes of otherwise finished work.
  const openGaps = openGapsOf(gaps, synthesis)
  if (options.signal?.aborted) problems.push('Review cancelled')
  const { decisions: decided, settledByAuthor, unparsedDecisionItems } = authorDecisionsOf(input.spec, synthesis, input.answers)
  // With take-recommended, record open decisions with takenDecision before the status is computed,
  // so status is ready when nothing else is open (F10).
  // A decision whose recommended option adds scope is never taken: it is a follow-up (NOM-79).
  const guarded = input.takeRecommended ? takeRecommendedGuarded(decided) : { decisions: decided, followUps: [] as DecisionRecord[] }
  const authorDecisions = guarded.decisions
  const status = problems.length ? 'incomplete' : openDecisions(authorDecisions).length ? 'needs-author' : 'ready'
  return { status, problems, authorDecisions, followUps: guarded.followUps, settledByAuthor, unparsedDecisionItems, findings, reviews, gaps, openGaps, synthesis, candidate, phases, reviewMs: Date.now() - started, tier: input.tier ?? null, seats, unlinkedFeatures: critic?.unlinkedFeatures ?? [] }
}
export type PipelineResult = Awaited<ReturnType<typeof runPipeline>>
