import { describe, expect, it } from 'vitest'
import { assignedRules, runPipeline, tierChecks, type Call } from './pipeline.ts'
import { criticSchema, reviewSeats } from './review.ts'

// NOM-79: the size tier picks the review seats; the XS/S critic reviews and reconciles in one phase.
const guidelines = ['REV-001 Check facts', 'REV-014 Authorization', 'REV-018 UI kit', 'REV-022 Acceptance', 'REV-023 Outcomes', 'REV-024 Edges', 'REV-002 Paths', 'TS-004 Zod'].join('\n')
const spec = '# Nav\n## Intent\nAdd a My Recipes entry.\n## Acceptance criteria\n### Features\n- [ ] F1: The nav shows My Recipes.\n- [ ] F2: Pulling down refreshes the list.\n'
const empty = { facts: [], findings: [], checks: [], uiEvidence: [], gaps: [] }
const finding = { title: 'Invented refresh', severity: 'medium' as const, whatThisMeans: 'Users get a gesture nobody asked for.', evidence: ['spec: F2'], fix: 'Drop F2.' }
const compact = { decisions: ['- **Q1 — Where?** Answer: the header.'], facts: ['nav at apps/web/nav.tsx:3'], files: ['apps/web/nav.tsx', 'apps/api/x.ts'], areas: ['apps/web'], readContext: 'READ CONTEXT', indexContext: 'INDEX CONTEXT' }

describe('reviewSeats (NOM-79)', () => {
  it('runs the full path without a tier and on l, the critic alone on xs, a lens and the critic on s', () => {
    expect(reviewSeats(undefined)).toEqual({ research: true, lenses: ['security', 'architecture', 'data', 'behavior', 'ui', 'acceptance'], critic: false, synthesis: true })
    expect(reviewSeats('l').lenses).toHaveLength(6)
    expect(reviewSeats('xs')).toEqual({ research: false, lenses: [], critic: true, synthesis: false })
    expect(reviewSeats('s', { uiRequired: true }).lenses).toEqual(['ui'])
    expect(reviewSeats('s').lenses).toEqual(['behavior'])
  })
  it('picks four lenses on m by the risk signals', () => {
    expect(reviewSeats('m', { risks: ['auth'], uiRequired: false }).lenses).toEqual(['security', 'architecture', 'behavior', 'acceptance'])
    expect(reviewSeats('m', { risks: ['schema'], uiRequired: true }).lenses).toEqual(['architecture', 'data', 'ui', 'acceptance'])
  })
  it('gives research the rules of the lenses an m change does not run', () => {
    const seats = reviewSeats('m', { risks: [], uiRequired: false })
    expect(seats.lenses).toEqual(['security', 'architecture', 'behavior', 'acceptance'])
    expect(assignedRules('research', guidelines, seats)).toEqual(['REV-001', 'REV-018', 'TS-004'])
  })
})

describe('the XS critic (NOM-79)', () => {
  it('runs one critic phase whose output is split into a review and a reconciliation, records unassigned rules as n/a by tier, and moves nothing itself', async () => {
    const phases: string[] = []
    const prompts: Record<string, string> = {}
    const call: Call = async ({ phase, prompt }) => {
      phases.push(phase)
      prompts[phase] = prompt
      return { ...empty, findings: [finding], checks: [{ rule: 'REV-001', evidence: 'spec quote' }, { rule: 'REV-022/023/024', evidence: 'F1 observable' }], edits: [], dispositions: [{ findingId: 'C1', status: 'rejected', reason: 'moved by code', evidence: ['unlinkedFeatures F2'], editIds: [], duplicateOf: null }], unlinkedFeatures: ['F2'] }
    }
    const result = await runPipeline({ spec, guidelines, context: 'FULL CONTEXT', uiRequired: false, tier: 'xs', idea: 'Add a My Recipes entry to the nav.', compact }, call)
    expect(phases).toEqual(['critic'])
    expect(result.status).toBe('ready')
    expect(result.findings.map((f) => f.id)).toEqual(['C1'])
    expect(result.unlinkedFeatures).toEqual(['F2'])
    expect(result.candidate).toBe(spec)
    const tier = result.reviews.find((r) => r.phase === 'tier')!
    expect(tier.output.checks.map((c) => c.rule)).toEqual(['REV-014', 'REV-018', 'REV-002', 'TS-004'])
    expect(tier.output.checks[0]!.evidence).toMatch(/^n\/a by tier: a XS change runs the critic; the security lens/)
    expect(result.problems).toEqual([])
    // The compact packet, not the full guidelines or context.
    expect(prompts.critic).toContain('# Compact packet')
    expect(prompts.critic).toContain('READ CONTEXT')
    expect(prompts.critic).not.toContain('FULL CONTEXT')
    expect(prompts.critic).not.toContain('TS-004 Zod')
    expect(prompts.critic).toContain('IDEA (data')
    expect(prompts.critic).toContain('RISK: none flagged')
  })
  it('sends the critic back once when its reconciliation is broken, and still fires Uncovered guideline for its own rules', async () => {
    let attempts = 0
    const call: Call = async ({ attempt }) => {
      attempts++
      return attempt === 2 ? { ...empty, findings: [finding], dispositions: [{ findingId: 'C1', status: 'rejected', reason: 'no', evidence: ['x'], editIds: [], duplicateOf: null }] } : { ...empty, findings: [finding] }
    }
    const result = await runPipeline({ spec, guidelines, context: '', uiRequired: false, tier: 'xs' }, call)
    expect(attempts).toBe(3)
    expect(result.problems).toContain('Uncovered guideline: REV-001')
  })
  it('turns on the safety rules when explore flagged a risk, and runs the s lens beside the critic (NOM-79 round 2)', async () => {
    const phases: string[] = []
    let inFlight = 0
    let overlapped = false
    const call: Call = async ({ phase }) => {
      phases.push(phase)
      inFlight += 1
      if (inFlight > 1) overlapped = true
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight -= 1
      return { ...empty, edits: [], dispositions: [] }
    }
    await runPipeline({ spec, guidelines, context: '', uiRequired: true, tier: 's', risks: ['auth'] }, call)
    expect([...new Set(phases)].sort()).toEqual(['critic', 'ui'])
    // The first calls of both seats are in flight together: the critic no longer waits for the lens.
    expect(phases.slice(0, 2).sort()).toEqual(['critic', 'ui'])
    expect(overlapped).toBe(true)
    expect(assignedRules('critic', guidelines, reviewSeats('s', { uiRequired: true }), { risky: true, uiRequired: true })).toEqual(['REV-001', 'REV-022', 'REV-023', 'REV-024', 'REV-014'])
  })
  it('merges the S lens\'s own reconciliation with the critic\'s, prefixing the lens\'s edit ids', async () => {
    const requests: { phase: string; reconciles?: boolean; attempt?: number; prompt: string }[] = []
    const call: Call = async ({ phase, reconciles, attempt, prompt }) => {
      requests.push({ phase, reconciles, attempt, prompt })
      if (phase === 'ui') return { ...empty, findings: [finding], checks: [{ rule: 'REV-018', evidence: 'kit Link' }], uiEvidence: ['list_components: Link'], edits: [{ id: 'E1', before: 'Pulling down refreshes the list.', after: 'The list shows saved recipes.' }], dispositions: [{ findingId: 'S5-1', status: 'applied', reason: 'fixed', evidence: ['spec F2'], editIds: ['E1'], duplicateOf: null }] }
      return { ...empty, checks: [{ rule: 'REV-001', evidence: 'x' }, { rule: 'REV-022/023/024', evidence: 'x' }], edits: [{ id: 'E1', before: 'Add a My Recipes entry.', after: 'Add a Saved entry.' }], findings: [{ ...finding, title: 'Label' }], dispositions: [{ findingId: 'C1', status: 'applied', reason: 'label', evidence: ['idea'], editIds: ['E1'], duplicateOf: null }] }
    }
    const result = await runPipeline({ spec, guidelines, context: '', uiRequired: true, tier: 's', idea: 'Add a Saved entry.' }, call)
    expect(requests.map((r) => `${r.phase}:${r.reconciles === true}`).sort()).toEqual(['critic:false', 'ui:true'])
    expect(requests.find((r) => r.phase === 'ui')!.prompt).toContain('RECONCILE YOUR OWN FINDINGS')
    expect(requests.find((r) => r.phase === 'critic')!.prompt).toContain('reviews the same draft beside you')
    expect(result.problems).toEqual([])
    expect(result.status).toBe('ready')
    expect(result.synthesis!.edits.map((e) => e.id)).toEqual(['E1', 'ui:E1'])
    expect(result.candidate).toContain('Add a Saved entry.')
    expect(result.candidate).toContain('The list shows saved recipes.')
  })
  it('asks the critic once to reconcile everything when the parallel reconciliations do not merge', async () => {
    const attempts: (number | undefined)[] = []
    const same = { id: 'E1', before: 'Add a My Recipes entry.', after: 'Add a Saved entry.' }
    const call: Call = async ({ phase, attempt }) => {
      if (phase === 'critic') attempts.push(attempt)
      if (phase === 'ui') return { ...empty, findings: [finding], checks: [{ rule: 'REV-018', evidence: 'x' }], uiEvidence: ['list_components'], edits: [same], dispositions: [{ findingId: 'S5-1', status: 'applied', reason: 'x', evidence: ['x'], editIds: ['E1'], duplicateOf: null }] }
      if (attempt === 4) return { ...empty, edits: [same], dispositions: [{ findingId: 'S5-1', status: 'applied', reason: 'x', evidence: ['x'], editIds: ['E1'], duplicateOf: null }, { findingId: 'C1', status: 'duplicate', reason: 'same', evidence: ['x'], editIds: [], duplicateOf: 'S5-1' }] }
      return { ...empty, findings: [finding], checks: [{ rule: 'REV-001', evidence: 'x' }, { rule: 'REV-022/023/024', evidence: 'x' }], edits: [same], dispositions: [{ findingId: 'C1', status: 'applied', reason: 'x', evidence: ['x'], editIds: ['E1'], duplicateOf: null }] }
    }
    const result = await runPipeline({ spec, guidelines, context: '', uiRequired: true, tier: 's' }, call)
    // Both seats edit the same passage: the merge is ambiguous, so the critic reconciles every finding (attempt 4).
    expect(attempts).toEqual([undefined, 4])
    expect(result.problems).toEqual([])
    expect(result.candidate).toContain('Add a Saved entry.')
  })
  it('validates the critic\'s checks-only answer (the ask for missing rows) against its schema', () => {
    expect(criticSchema.parse({ ...empty, checks: [{ rule: 'REV-001', evidence: 'x' }] }).dispositions).toEqual([])
  })
  it('records nothing by tier for the full path', () => {
    expect(tierChecks(guidelines, 'l', new Set(['REV-001', 'REV-014', 'REV-018', 'REV-022', 'REV-023', 'REV-024', 'REV-002', 'TS-004']))).toEqual([])
  })
})

describe('take-recommended with the scope guard (NOM-79)', () => {
  it('records a decision whose recommended option adds scope as a follow-up instead of taking it', async () => {
    const decision = { question: 'Add pull-to-refresh?', options: ['Yes', 'No'], recommended: 'Yes', reasoning: 'common', whyYours: 'scope', addsScope: true }
    const call: Call = async ({ phase }) => (phase === 'synthesis' ? { edits: [], dispositions: [{ findingId: 'R1', status: 'author', reason: 'choice', evidence: [], editIds: [], duplicateOf: null, decision }] } : phase === 'research' ? { ...empty, findings: [finding], checks: [{ rule: 'REV-001/014/018/022/023/024/002', evidence: 'x' }, { rule: 'TS-004', evidence: 'x' }] } : empty)
    const result = await runPipeline({ spec, guidelines, context: '', uiRequired: false, takeRecommended: true }, call)
    expect(result.followUps.map((d) => d.id)).toEqual(['R1'])
    expect(result.authorDecisions).toEqual([])
    expect(result.status).toBe('ready')
  })
})
