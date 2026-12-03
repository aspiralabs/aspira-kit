import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withoutProvenance } from './knowledge-snapshot.ts'
import { agentMessage, autoLoadedInstructions, estimateTokens, filterGotchas, pathTerms, promptParts, pruneTerms, READ_CAP_TOKENS, sessionInstructions } from './session-prompt.ts'

// NOM-79 round 2: what a --local prompt leaves out because the session already has it, and how big a prompt file may be.
const agents = '# shop\n\n## About this project\n\nA shop.\n\n## Gotchas\n\n- The site header lives in apps/web/components/site-header.tsx; keep its links in menuItems.\n- Prisma migrations run in CI only.\n  Never by hand.\n- The iOS tab bar is FloatingTabBar.\n\n## Commands\n\n- pnpm test\n'
const files = new Map([['CLAUDE.md', '@AGENTS.md\n'], ['AGENTS.md', agents], ['apps/web/AGENTS.md', 'Web rules.\n'], ['apps/web/components/site-header.tsx', 'x']])

describe('the repository instructions the session already loads', () => {
  it('names CLAUDE.md and what it imports when the session works in the repository, and keeps the rest inline', async () => {
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'session-prompt-')))
    await mkdir(join(repo, 'apps', 'web'), { recursive: true })
    const loaded = autoLoadedInstructions(files, repo, repo)
    expect([...loaded].sort()).toEqual(['AGENTS.md', 'CLAUDE.md'])
    const text = sessionInstructions(files, loaded)
    expect(text).toMatch(/^ALREADY IN YOUR CONTEXT: CLAUDE\.md, AGENTS\.md|^ALREADY IN YOUR CONTEXT: AGENTS\.md, CLAUDE\.md/)
    // AGENTS.md is not duplicated: its body is nowhere in the prompt text.
    expect(text).not.toContain('## Gotchas')
    expect(text).not.toContain('A shop.')
    expect(text).toContain('SOURCE apps/web/AGENTS.md\nWeb rules.')
    // A session working elsewhere loads none of them: everything stays inline, as before.
    expect(autoLoadedInstructions(files, repo, tmpdir()).size).toBe(0)
    expect(sessionInstructions(files, new Set())).toContain('SOURCE AGENTS.md\n# shop')
  })
  it('keeps only the gotchas that mention a touched path, a path segment or a spec term', () => {
    const kept = filterGotchas(agents, pathTerms(['apps/web/components/site-header.tsx']))
    expect(kept).toContain('menuItems')
    expect(kept).not.toContain('Prisma migrations')
    expect(kept).not.toContain('FloatingTabBar')
    expect(kept).toContain('## About this project\n\nA shop.')
    expect(kept).toContain('## Commands\n\n- pnpm test')
    expect(kept).toMatch(/2 gotchas that mention none of the touched paths/)
    expect(filterGotchas(agents, ['FloatingTabBar'])).toContain('The iOS tab bar is FloatingTabBar.')
  })
})

describe('the prompt texts left out', () => {
  it('drops the glossary entries the reference never uses', () => {
    const idea = '# Idea\n\nAdd Saved.\n\n### Terms\n\n- **Saved**: the shortcut.\n\n*Avoid*: My Recipes\n\n- **Pantry**: the store cupboard.\n\n## Next\n'
    const pruned = pruneTerms(idea, 'The header shows Saved.')
    expect(pruned).toContain('- **Saved**: the shortcut.\n\n*Avoid*: My Recipes')
    expect(pruned).not.toContain('Pantry')
    expect(pruned).toContain('## Next')
    expect(pruneTerms(idea, 'Saved and Pantry')).toBe(idea)
  })
  it('drops the guidelines\' provenance header', () => {
    expect(withoutProvenance('<!-- knowledge-snapshot\n{"a":1}\n-->\n\n# Rules\nREV-001')).toBe('# Rules\nREV-001')
    expect(withoutProvenance('# Rules')).toBe('# Rules')
  })
})

describe('prompt files under the Read cap', () => {
  it('splits a prompt too big for one Read into parts that each fit, and the message names one Read per part', () => {
    const big = Array.from({ length: 4000 }, (_, i) => `line ${i}: ${'x'.repeat(30)}`).join('\n')
    expect(estimateTokens(big)).toBeGreaterThan(READ_CAP_TOKENS)
    const parts = promptParts(big, (n) => `/w/p.part${n}.md`)
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) expect(estimateTokens(part)).toBeLessThan(READ_CAP_TOKENS)
    expect(parts[0]).toContain('(Continued in /w/p.part2.md')
    expect(parts.join('\n')).toContain('line 3999')
    expect(promptParts('small', () => 'x')).toEqual(['small'])
    expect(agentMessage('/w/p.md', '/w/o.json')).toBe('Read /w/p.md with the Read tool in one call (not cat or another Bash command; it fits in one Read) and follow it exactly. Write your JSON result to /w/o.json with the Write tool. Reply with one line.')
    expect(agentMessage('/w/p.md', '/w/o.json', ['/w/p.part2.md'])).toContain('Read /w/p.md, then /w/p.part2.md with the Read tool, one call each')
  })
})
