import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { encodeTrace } from '@aspiralabs/ai/common/lib/telemetry'
import { stepCommand } from '#build-feature/route.ts'
import { emptyRunState, runStateSchema } from '#build-feature/run-state.ts'
import { readSizeTier, sizeFacts, sizeTierLines } from '#build-feature/size-tier.ts'
import { renderBuildSummary } from '#build-feature/summary.ts'
import { runSpans } from '#build-feature/telemetry.ts'

// NOM-79: --size and --full-review ride to the spec writer and the planner; the computed tier is
// read back into the run state for the Build Summary and the telemetry.
const temps: string[] = []
afterAll(async () => { for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true }) })
const RUN = 'run-20261012T090000Z'

describe('--size and --full-review in a build-feature run (NOM-79)', () => {
  it('passes both to the spec writer and the planner in the default mode, and to no other step', () => {
    const facts = { id: 'KIT-11', app: '.', mode: 'local' as const, ...sizeFacts({ size: 'xs', fullReview: true }) }
    expect(stepCommand('Ready: Idea', facts).command).toMatch(/aspira-spec-writer KIT-11 .*--take-recommended --size xs --full-review$/)
    expect(stepCommand('Ready: Spec', facts).command).toMatch(/--take-recommended --size xs --full-review$/)
    expect(stepCommand('Idea', facts).command).not.toContain('--size')
    expect(stepCommand('Ready: Plan', facts).command).not.toContain('--size')
    expect(stepCommand('Ready: Spec', { id: 'KIT-11', app: '.', mode: 'local' }).command).not.toContain('--size')
    expect(stepCommand('Ready: Spec', { ...facts, mode: 'cloud' }).command).not.toContain('--size')
  })
  it('keeps the tier in the run state (a state written before it parses as none) and reads it from the export', async () => {
    expect(emptyRunState().sizeTier).toBeNull()
    expect(runStateSchema.parse({ runs: [{ runId: RUN, command: 'x', startedAt: '2026-10-12T09:00:00.000Z', size: 'xs', fullReview: true }] }).runs[0]).toMatchObject({ size: 'xs', fullReview: true })
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'size-tier-')))
    temps.push(folder)
    expect(await readSizeTier(folder, 'spec-writer')).toBeNull()
    await mkdir(join(folder, 'spec.reviewed', 'trace'), { recursive: true })
    await writeFile(join(folder, 'spec.reviewed', 'trace', 'review.json'), JSON.stringify({ status: 'ready', sizeTier: { tier: 'xs', reasons: ['2 files in 1 app, UI/copy/nav only'] } }))
    expect(await readSizeTier(folder, 'spec-writer')).toEqual({ tier: 'xs', reasons: ['2 files in 1 app, UI/copy/nav only'], step: 'spec-writer' })
  })
  it('shows the tier in the Build Summary and as the aspira.size_tier attribute of the run span', async () => {
    const state = { ...emptyRunState(), runs: [{ runId: RUN, command: '/aspira-build-feature KIT-11', startedAt: '2026-10-12T09:00:00.000Z', endedAt: null, ended: null, mode: 'local' as const, autonomous: false }], sizeTier: { tier: 'xs' as const, reasons: ['2 files'], step: 'spec-writer' } }
    expect(sizeTierLines(state)).toEqual(['Size tier: XS (from the spec-writer: 2 files)'])
    expect(sizeTierLines(emptyRunState())).toEqual([])
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'size-tier-summary-')))
    temps.push(repo)
    const summary = await renderBuildSummary({ ticket: { id: 'KIT-11', title: 'X', url: 'https://app.notion.com/p/kit-11-x-0000000000000000000000000011' }, state, repo, now: '2026-10-12T10:00:00.000Z' })
    expect(summary).toContain('Size tier: XS (from the spec-writer: 2 files)')
    const { root } = runSpans(state, RUN, '2026-10-12T10:00:00.000Z')
    const span = encodeTrace(root, { kitVersion: '1.0.0', ticketId: 'KIT-11', runId: RUN, mode: 'local' }).resourceSpans[0]!.scopeSpans[0]!.spans.find((each) => each.name === 'build-feature')!
    expect(span.attributes).toContainEqual({ key: 'aspira.size_tier', value: { stringValue: 'xs' } })
  })
})
