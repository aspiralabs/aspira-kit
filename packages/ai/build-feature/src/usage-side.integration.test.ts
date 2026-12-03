// KIT-93 at seam S1 (the driver CLI as `build-feature.sh local` runs it, through driver.test-helper.ts):
// the step report is read before the Agent tool's numbers arrive, as the SKILL.md's "never hold the run"
// rule makes happen, and the numbers land in the stage's usage side file afterwards. NOM-11's implementor
// was "not reported" and its Cost and time total "partial, excludes implementor" though it ran 10 minutes.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanup, project } from './driver.test-helper.ts'
import { SLOW, at, attr, kitVersions, readTrace, reportUsage, stopWith } from './telemetry.integration.shared.ts'
import { writeSideUsage } from '#build-feature/usage-side.ts'

afterAll(cleanup)

describe('KIT-93: late Agent usage reaches the Build Summary and the telemetry', () => {
  it('a report read before its usage arrived still ends with the usage, and an interim then a final notification keep the final numbers', async () => {
    const h = await project({ status: 'Ready: Plan', mode: 'cloud', files: kitVersions() })
    h.setNow(at('09:00:00'))
    const step = await h.advance({}, await h.start())
    const agentUsage = step.stage?.agentUsage as { file: string; command: string } | undefined
    expect(agentUsage?.command).toContain(`--run ${h.runId} --nonce ${String(step.stage?.nonce)}`)
    h.setNow(at('09:10:30'))
    // The report carries no numbers: the driver reads it at once and goes on.
    await reportUsage(h, step.stage, 'complete', { tokens: null, wallMs: null })
    await h.next()
    // The notifications arrive afterwards: an interim one first, then the final one.
    const entry = { runId: h.runId!, nonce: String(step.stage?.nonce), writtenAt: at('09:11:00'), toolUses: 120, model: null }
    await writeSideUsage(agentUsage!.file, { ...entry, final: false, tokens: 400_000, wallMs: 300_000 })
    await writeSideUsage(agentUsage!.file, { ...entry, final: true, tokens: 1_105_687, wallMs: 612_000 })
    await writeSideUsage(agentUsage!.file, { ...entry, final: false, tokens: 1, wallMs: 1 })
    await stopWith(h)
    const summary = await h.summary()
    const trace = await readTrace(h.folder, h.runId)
    expect({
      line: summary.includes(`- implementor (${h.runId}): 1,105,687 tokens, 10m12s`),
      notReported: summary.includes(`- implementor (${h.runId}): not reported`),
      partial: summary.includes('partial, excludes implementor'),
      telemetry: attr(trace.step('implementor'), 'aspira.tokens.total'),
    }).toEqual({ line: true, notReported: false, partial: false, telemetry: 1_105_687 })
  }, SLOW)

  it('tells every step subagent to copy each <usage> block verbatim and leave a missing value null, never an estimate', async () => {
    const h = await project({ status: 'Ready: Plan', mode: 'cloud', files: kitVersions() })
    const step = await h.advance({}, await h.start())
    const prompt = await readFile(String(step.stage?.prompt), 'utf8')
    expect([prompt.includes('verbatim from the <usage> block'), prompt.includes('never an estimate'), prompt.includes('leave your own tokens and wallMs null')]).toEqual([true, true, true])
  }, SLOW)

  it('never puts a side file of another run onto this run\'s step', async () => {
    const h = await project({ status: 'Ready: Plan', mode: 'cloud', files: kitVersions() })
    h.setNow(at('09:00:00'))
    const step = await h.advance({}, await h.start())
    const file = (step.stage?.agentUsage as { file: string }).file
    h.setNow(at('09:10:30'))
    await reportUsage(h, step.stage, 'complete', null)
    await h.next()
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ runId: 'run-20261012T080000Z', nonce: String(step.stage?.nonce), final: true, writtenAt: at('09:11:00'), tokens: 97_422, wallMs: 252_000 }))
    await stopWith(h)
    expect((await h.summary()).includes(`- implementor (${h.runId}): not reported`)).toBe(true)
  }, SLOW)
})
