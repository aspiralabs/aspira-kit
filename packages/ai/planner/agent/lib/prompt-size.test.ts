// NOM-79 round 2: on a NOM-79-shaped S spec the planner runs one research-plan phase whose prompt fits one
// Read with margin and does not repeat the repository's AGENTS.md; on M, research's prompt stays under the cap.
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DRAFT, EXPLORATION, REQUIRED_PAGES, writeNom79Repo } from '@aspiralabs/ai/common/lib/nom79-fixture.test-helper'
import { COMBINED_PROMPT_TARGET_TOKENS, estimateTokens, PROMPT_TARGET_TOKENS } from '@aspiralabs/ai/common/lib/session-prompt'
import { runLocal } from './local.ts'
import { writeSnapshot } from './snapshot.test-helper.ts'

async function fixture(tier: 's' | 'm') {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'planner-size-')))
  const repo = join(dir, 'repo')
  await writeNom79Repo(repo)
  const folder = join(dir, 'nom-79')
  await mkdir(join(folder, 'spec.reviewed', 'trace'), { recursive: true })
  await writeFile(join(folder, 'spec.reviewed', 'spec.reviewed.md'), DRAFT)
  await writeFile(join(folder, 'spec.reviewed', 'trace', 'review.json'), JSON.stringify({ sizeTier: { tier, computed: tier, floor: null, reasons: ['6 files in 2 apps'] }, exploration: EXPLORATION }))
  const guidelinesPath = join(dir, 'REQUIRED.md')
  await writeSnapshot(guidelinesPath, REQUIRED_PAGES)
  return { repo, input: { specPath: join(folder, 'spec.reviewed', 'spec.reviewed.md'), repoPath: repo, guidelinesPath, outputDir: join(folder, 'plan.review') } }
}

describe('--local planner prompt files (NOM-79 round 2)', () => {
  it('runs one research-plan phase on S, under the combined target in one file, with AGENTS.md named once and the UI catalog read required', async () => {
    const { repo, input } = await fixture('s')
    const first = await runLocal(input, { env: { ASPIRA_SESSION_CWD: repo } })
    if (!first.pending) throw new Error(`expected a stage, got ${first.status}: ${first.problems.join('; ')}`)
    expect(first.tasks.map((task) => task.id)).toEqual(['research-plan'])
    const prompt = await readFile(first.tasks[0]!.prompt, 'utf8')
    const tokens = estimateTokens(prompt)
    console.info(`NOM-79 S fixture planner prompt (estimated tokens): research-plan ${tokens}`)
    expect(tokens).toBeLessThanOrEqual(COMBINED_PROMPT_TARGET_TOKENS)
    expect(first.tasks[0]!.parts).toBeUndefined()
    expect(prompt).toContain('ALREADY IN YOUR CONTEXT: AGENTS.md, CLAUDE.md')
    expect(prompt).not.toContain('## Gotchas')
    expect(prompt).not.toContain('SOURCE CLAUDE.md')
    // The touched files in short windows, not whole: the 172-line header is cut around its cited line.
    expect(prompt).toMatch(/SOURCE apps\/web\/components\/marketing\/site-header\.tsx \(173 lines; windows /)
    expect(prompt).toContain('This change touches UI files, so before you write the plan call the session\'s aspiralabs-ui MCP server: list_components')
    expect(prompt).toContain('"n/a: <every such rule ID')
  })

  it('keeps M research under the M target and the Read cap, with the full rule text and no repeated AGENTS.md', async () => {
    const { repo, input } = await fixture('m')
    const env = { ASPIRA_SESSION_CWD: repo }
    const explore = await runLocal(input, { env })
    if (!explore.pending) throw new Error('expected a stage')
    expect(explore.stage).toBe('explore')
    for (const task of explore.tasks) {
      expect(estimateTokens(await readFile(task.prompt, 'utf8'))).toBeLessThanOrEqual(PROMPT_TARGET_TOKENS.m)
      await writeFile(task.output, JSON.stringify({ facts: ['header links (apps/web/components/marketing/site-header.tsx:20)'], touches: [], gaps: [] }))
    }
    const first = await runLocal(input, { env })
    if (!first.pending) throw new Error('expected a stage')
    expect(first.tasks.map((task) => task.id)).toEqual(['research'])
    const prompt = await readFile(first.tasks[0]!.prompt, 'utf8')
    console.info(`NOM-79 M fixture planner prompt (estimated tokens): research ${estimateTokens(prompt)}`)
    expect(estimateTokens(prompt)).toBeLessThanOrEqual(PROMPT_TARGET_TOKENS.m)
    expect(prompt).not.toContain('## Gotchas')
    expect(prompt).not.toContain('"n/a: <every such rule ID')
  })
})
