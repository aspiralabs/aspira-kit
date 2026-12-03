// NOM-79 round 2: on a NOM-79-shaped S change every --local phase prompt fits one Read with margin, the
// repository's AGENTS.md is not repeated when the session already loads it, and the S specialist and
// critic run as one stage of two tasks.
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DRAFT, EXPLORATION, IDEA, REQUIRED_PAGES, writeNom79Repo } from '@aspiralabs/ai/common/lib/nom79-fixture.test-helper'
import { estimateTokens, PROMPT_TARGET_TOKENS, READ_CAP_TOKENS } from '@aspiralabs/ai/common/lib/session-prompt'
import { runLocal } from './local.ts'
import { writeSnapshot } from './snapshot.test-helper.ts'

async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'spec-writer-size-')))
  const repo = join(dir, 'repo')
  await writeNom79Repo(repo)
  await mkdir(join(dir, 'nom-79'))
  const ideaPath = join(dir, 'nom-79', 'idea.md')
  await writeFile(ideaPath, IDEA)
  const guidelinesPath = join(dir, 'REQUIRED.md')
  await writeSnapshot(guidelinesPath, REQUIRED_PAGES)
  return { dir, repo, input: { ideaPath, guidelinesPath, repoPath: repo, uiRequired: true } }
}

const step = async (input: Parameters<typeof runLocal>[0], env: Record<string, string>) => {
  const result = await runLocal(input, { env })
  if (!result.pending) throw new Error(`expected a stage, got ${result.status}: ${JSON.stringify(result.problems)}`)
  return result
}

describe('--local prompt files on an S change (NOM-79 round 2)', () => {
  it('keeps every phase prompt under the S target, never repeats AGENTS.md, and runs the ui specialist beside the critic', async () => {
    const { repo, input } = await fixture()
    const env = { ASPIRA_SESSION_CWD: repo }
    const sizes: Record<string, number> = {}
    const prompts: Record<string, string> = {}
    const explore = await step(input, env)
    expect(explore.stage).toBe('explore')
    for (const task of explore.tasks) prompts[task.phase] = await readFile(task.prompt, 'utf8')
    await writeFile(explore.tasks[0]!.output, JSON.stringify(EXPLORATION))
    const draft = await step(input, env)
    expect(draft.stage).toBe('draft')
    prompts.draft = await readFile(draft.tasks[0]!.prompt, 'utf8')
    await writeFile(draft.tasks[0]!.output, JSON.stringify({ spec: DRAFT, assumptions: [] }))
    const review = await step(input, env)
    // One stage, two tasks: the S lens and the critic both review the draft, so they launch together.
    expect(review.stage).toBe('critic')
    expect(review.tasks.map((task) => [task.phase, task.model])).toEqual([['ui', 'sonnet'], ['critic', 'sonnet']])
    for (const task of review.tasks) {
      prompts[task.phase] = await readFile(task.prompt, 'utf8')
      expect(task.parts).toBeUndefined()
      expect(task.agentPrompt).toBe(`Read ${task.prompt} with the Read tool in one call (not cat or another Bash command; it fits in one Read) and follow it exactly. Write your JSON result to ${task.output} with the Write tool. Reply with one line.`)
    }
    for (const [phase, text] of Object.entries(prompts)) {
      sizes[phase] = estimateTokens(text)
      expect(sizes[phase], phase).toBeLessThanOrEqual(PROMPT_TARGET_TOKENS.s)
      // AGENTS.md is in the session's context already: named once, never inlined.
      expect(text, phase).toContain('ALREADY IN YOUR CONTEXT: AGENTS.md, CLAUDE.md')
      expect(text, phase).not.toContain('## Gotchas')
      expect(text, phase).not.toContain('## About this project')
      expect(text, phase).not.toContain('knowledge-snapshot')
      expect(text, phase).toContain('with the Write tool, in one call')
    }
    // Terms the idea and the spec never use, and the decisions the spec already carries, are not sent again.
    expect(prompts.critic).not.toContain('Larder')
    expect(prompts.critic!.split('Is the shortcut decision number 10').length - 1).toBe(1)
    expect(prompts.ui!.split('Is the shortcut decision number 10').length - 1).toBe(1)
    // The touched files and their siblings, not every path under the two apps.
    expect(prompts.critic).toContain('## Paths beside the touched files')
    expect(prompts.critic).toContain('- apps/web/components/marketing/marketing-1.tsx')
    expect(prompts.critic).not.toContain('feature-1/view-1.tsx')
    expect(prompts.ui).toContain('RECONCILE YOUR OWN FINDINGS')
    console.info(`NOM-79 S fixture prompt sizes (estimated tokens): ${JSON.stringify(sizes)}`)

    // Both seats answer; the run exports ready, with the lens's edit merged under its own prefix.
    const [ui, critic] = review.tasks
    await writeFile(ui!.output, JSON.stringify({ facts: [], findings: [{ title: 'Tab label', severity: 'low', whatThisMeans: 'The tab reads differently from the header.', evidence: ['apps/ios/Nomnomzz/UI/FloatingTabBar.swift:12'], fix: 'Name it Saved.' }], checks: [{ rule: 'REV-018', evidence: 'kit Link reused' }], uiEvidence: ['list_components: Link'], gaps: [], edits: [], dispositions: [{ findingId: 'S5-1', status: 'rejected', reason: 'already Saved in F1', evidence: ['spec F1'], editIds: [], duplicateOf: null }] }))
    await writeFile(critic!.output, JSON.stringify({ facts: [], findings: [], checks: [{ rule: 'REV-001', evidence: 'facts cite files' }, { rule: 'REV-022/023/024', evidence: 'F1-F8 observable' }], uiEvidence: [], gaps: [], edits: [], dispositions: [], unlinkedFeatures: [] }))
    const done = await runLocal(input, { env })
    expect(done).toMatchObject({ pending: false, status: 'ready', sizeTier: 's' })
  })

  it('keeps only the gotchas about the touched paths on S when the session is not known to load AGENTS.md', async () => {
    const { input } = await fixture()
    const env = { ASPIRA_SESSION_CWD: tmpdir() }
    const explore = await step(input, env)
    // Explore runs before the tier is known: the instructions are inline in full, as before.
    expect(await readFile(explore.tasks[0]!.prompt, 'utf8')).toContain('## Gotchas')
    await writeFile(explore.tasks[0]!.output, JSON.stringify(EXPLORATION))
    const draft = await step(input, env)
    await writeFile(draft.tasks[0]!.output, JSON.stringify({ spec: DRAFT, assumptions: [] }))
    const review = await step(input, env)
    for (const task of review.tasks) {
      const text = await readFile(task.prompt, 'utf8')
      expect(estimateTokens(text)).toBeLessThan(READ_CAP_TOKENS)
      expect(text).toContain('The site header (apps/web/components/marketing/site-header.tsx) renders menuItems')
      expect(text).toContain('FloatingTabBar.swift owns the iOS tab order')
      expect(text).not.toContain('The gotcha rule 40 keeps')
      expect(text).toMatch(/38 gotchas that mention none of the touched paths/)
    }
  })
})
