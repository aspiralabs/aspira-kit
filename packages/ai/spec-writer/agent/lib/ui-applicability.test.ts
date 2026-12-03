import { describe, expect, it } from 'vitest'
import type { Call } from '@aspiralabs/ai/spec-reviewer/lib/pipeline'
import { uiApplicability, tierFor, writePipeline } from './writer.ts'

// KIT-95: NOM-11, a read-only CLI export script (size tier s), ended incomplete on "UI catalog/component
// evidence missing": the idea's words read as UI, so the ui seat ran and the run required an aspiralabs-ui
// read it had no use for. When explore's touches and the draft's blast radius name no UI file, the check
// is recorded as not applicable; a spec that touches a UI file still needs the catalog evidence.
const guidelines = 'REV-001 Check facts\nREV-022 Acceptance'
// "page" is one of uiPattern's words: before KIT-95 this idea alone made the run require the UI catalog.
const idea = 'Add a script that exports one account\'s data as JSON, page by page, for support requests.\n'
const cliDraft = '# Account data export\n## Intent\nSupport can export an account.\n## Acceptance criteria\n### Features\n- [ ] F1: Running the export script for an account writes its data as JSON.\n## Blast radius\n- `scripts/export-account.ts`\n- `scripts/export-account.test.ts`\n## Out of scope\n- none\n'
const uiDraft = '# Export button\n## Intent\nPeople export their own data.\n## Acceptance criteria\n### Features\n- [ ] F1: The settings page shows an Export button that downloads the data.\n## Blast radius\n- `apps/web/components/export-button.tsx`\n## Out of scope\n- none\n'
const cliExploration = { facts: ['accounts are read in scripts/lib/db.ts:4'], constraints: [], questions: [], uiEvidence: [], gaps: [], touches: ['scripts/export-account.ts', 'scripts/export-account.test.ts'] }
const uiExploration = { ...cliExploration, touches: ['apps/web/components/export-button.tsx', 'apps/web/components/export-button.test.tsx'] }

/** A review mock in which no seat ever calls the aspiralabs-ui MCP: uiEvidence is always empty. */
function mock(exploration: object, draft: string) {
  const phases: string[] = []
  const call: Call = async ({ phase }) => {
    phases.push(phase)
    if (phase === 'explore') return exploration
    if (phase === 'draft') return { spec: draft, assumptions: [] }
    return { facts: [], findings: [], checks: [{ rule: 'REV-001/022', evidence: 'x' }], uiEvidence: [], gaps: [], edits: [], dispositions: [], unlinkedFeatures: [] }
  }
  return { phases, call }
}

describe('the UI-evidence check in the spec writer (KIT-95)', () => {
  it('records the check as not applicable for a CLI-only spec, runs no ui seat, and goes ready on the first pass without an aspiralabs-ui MCP call', async () => {
    const { phases, call } = mock(cliExploration, cliDraft)
    const result = await writePipeline({ idea, guidelines, context: '', uiRequired: true, uiInferred: true }, call)
    expect(result.sizeTier.tier).toBe('s')
    expect(phases).not.toContain('ui')
    expect(result.problems).not.toContain('UI catalog/component evidence missing')
    expect(result.ui).toMatchObject({ required: false, reason: expect.stringContaining('not applicable') })
    expect(result.review?.openGaps).toEqual([])
    expect(result.status).toBe('ready')
  })

  it('still flags a UI spec whose seats made no catalog read', async () => {
    const { call } = mock(uiExploration, uiDraft)
    const result = await writePipeline({ idea, guidelines, context: '', uiRequired: true, uiInferred: true }, call)
    expect(result.ui?.required).toBe(true)
    expect(result.problems).toContain('UI catalog/component evidence missing')
    expect(result.status).toBe('incomplete')
  })

  it('keeps the check when UI was asked for, or when no touched paths are known', () => {
    const cli = tierFor({ idea }, cliExploration)
    expect(uiApplicability({ uiRequired: true }, cli, cliDraft).required).toBe(true)
    expect(uiApplicability({ uiRequired: true, uiInferred: true }, cli, cliDraft).required).toBe(false)
    const { touches: _touches, ...without } = cliExploration
    expect(uiApplicability({ uiRequired: true, uiInferred: true }, tierFor({ idea }, without), '# x\n').required).toBe(true)
    // A UI path in the draft's blast radius keeps it even when explore's touches have none.
    expect(uiApplicability({ uiRequired: true, uiInferred: true }, cli, uiDraft).required).toBe(true)
  })
})
