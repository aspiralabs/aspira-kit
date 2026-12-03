// A NOM-79-shaped S change for the prompt-size tests (NOM-79 round 2): a nav shortcut in a web header and
// an iOS tab bar, in a repository whose root CLAUDE.md imports a 16KB AGENTS.md, with a groomed idea
// (ten decisions and a glossary), 25 required rules, six touched files and a few hundred other paths. The
// sizes follow the benchmark (/workspace/bench/profile-c2); the text is synthetic.

import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { GROOMER_MARKER_PREFIX } from './groom-record.ts'
import type { LoadedPage } from './knowledge.ts'

const sentence = (topic: string, i: number) => `The ${topic} rule ${i} keeps the shop's behavior predictable for people who cook every day, and it is checked in review before merge.`
const lines = (count: number, make: (i: number) => string) => Array.from({ length: count }, (_, i) => make(i + 1)).join('\n')

export const TOUCHES = [
  'apps/web/components/marketing/site-header.tsx',
  'apps/web/components/marketing/site-header.test.tsx',
  'apps/ios/Nomnomzz/UI/FloatingTabBar.swift',
  'apps/ios/Nomnomzz/App/RootView.swift',
  'apps/ios/Nomnomzz/Screens/Social/MyCookbooksView.swift',
  'apps/ios/Nomnomzz/App/Router.swift',
]

/** The root AGENTS.md: About this project (~4.8KB) and Gotchas (~11KB), as the benchmark's. */
export const AGENTS_MD = `# nomnomzz\n\nRecipes, cookbooks and meal plans.\n\n## About this project\n\n${lines(34, (i) => sentence('project', i))}\n\n## Gotchas\n\n${lines(40, (i) => `- ${i === 3 ? 'The site header (apps/web/components/marketing/site-header.tsx) renders menuItems for desktop and mobile; ' : i === 7 ? 'FloatingTabBar.swift owns the iOS tab order; ' : ''}${sentence('gotcha', i)} ${sentence('detail', i)}`)}\n\n## Commands\n\n- pnpm test\n- pnpm lint\n`

const decisions = lines(10, (i) => `- **Q${i} — Is the shortcut decision number ${i} settled the way the groomer recorded it, for web and iOS alike, with the Profile page unchanged?** Answer: Yes, as recommended for case ${i}. Why: ${sentence('decision', i)} ${sentence('reason', i)}`)

/** The groomed idea: problem, scope, ten decisions and a glossary with two terms the spec never uses. */
export const IDEA = `# Add 'My Recipes' nav bar shortcut across all surfaces\n\n## Problem\n\nReaching saved recipes takes three clicks through Profile.\n\n## Scope\n\n- Web (desktop)\n- Mobile web\n- Native iOS\n\n${GROOMER_MARKER_PREFIX}2026-12-02\n\n### Decisions\n\n${decisions}\n\n### Terms\n\n- **Saved**: the label for the shortcut to the recipes a person has put in a cookbook.\n\n*Avoid*: My Recipes, My Cookbooks\n\n- **Larder**: the pantry inventory of a household, with quantities and expiry dates.\n\n*Avoid*: Pantry list\n\n- **Batch cook**: a session that cooks several recipes at once for the week ahead.\n\n*Avoid*: Meal prep\n`

/** The required guidelines: 25 REV rules of a few hundred bytes each, under the two required pages. */
export const REQUIRED_PAGES: LoadedPage[] = [
  { id: '11111111-1111-1111-1111-111111111111', title: 'Agent Instructions', url: 'https://www.notion.so/Agent-Instructions-11111111111111111111111111111111', markdown: `${lines(12, (i) => sentence('agent', i))}\n\n${lines(25, (i) => `REV-${String(i).padStart(3, '0')} ${sentence('review', i)} ${sentence('evidence', i)}`)}` },
  { id: '22222222-2222-2222-2222-222222222222', title: 'Review Verification', url: 'https://www.notion.so/Review-Verification-22222222222222222222222222222222', markdown: lines(20, (i) => sentence('verification', i)) },
]

/** The explore phase's answer: fifteen cited facts and the six touched files (two apps: an S change). */
export const EXPLORATION = {
  facts: lines(15, (i) => `${TOUCHES[i % TOUCHES.length]}:${10 + i}: fact ${i} about the header links and the tab bar order`).split('\n'),
  constraints: ['Reuse @aspiralabs/ui Link (AGENTS.md)'],
  questions: [],
  uiEvidence: ['list_components: Link, NavigationMenu'],
  gaps: [],
  touches: TOUCHES,
}

/** The draft: every section the contract has, the ten decisions copied verbatim, eight Features. */
export const DRAFT = `# Saved: a top-level shortcut to the cookbooks that hold a person's saved recipes\n\n## Intent\n\n${lines(4, (i) => sentence('intent', i))}\n\n## Decisions\n\n${decisions}\n\n## Approach\n\n${lines(14, (i) => sentence('approach', i))}\n\n## Constraints\n\n${lines(5, (i) => `- ${sentence('constraint', i)}`)}\n\n## Acceptance criteria\n\n### Features\n\n${lines(8, (i) => `- [ ] F${i}: The Saved shortcut behaves as decided in case ${i}, on web and iOS.`)}\n\n## Assumptions\n\n${lines(6, (i) => `- ${sentence('assumption', i)}`)}\n\n## Out of scope\n\n- Android: there is no Android app.\n\n## Blast radius\n\n${TOUCHES.map((path) => `- \`${path}\``).join('\n')}\n- Excluded:\n  - \`apps/web/app/cookbooks/page.tsx\`\n`

const source = (count: number, make: (i: number) => string) => `${lines(count, make)}\n`

/** Writes the repository (git init and one commit) at `repo`. */
export async function writeNom79Repo(repo: string): Promise<void> {
  const files: [string, string][] = [
    ['CLAUDE.md', '@AGENTS.md\n'],
    ['AGENTS.md', AGENTS_MD],
    ['package.json', '{"name":"nomnomzz","private":true,"scripts":{"test":"vitest run","lint":"eslint ."}}\n'],
    [TOUCHES[0]!, source(172, (i) => (i === 20 ? 'const menuItems = [{ href: "/explore", label: "Explore" }, { href: "/cookbooks", label: "Cookbooks" }]' : `  <Link className="header-link-${i}" href="/path/${i}">Item ${i}</Link>`))],
    [TOUCHES[1]!, source(92, (i) => `  it('renders header case ${i}', () => { expect(screen.getByText('Item ${i}')).toBeVisible() })`)],
    [TOUCHES[2]!, source(72, (i) => `        TabButton(tab: .tab${i}, systemImage: "circle.${i}")`)],
    [TOUCHES[3]!, source(121, (i) => `            case .route${i}: RouteView${i}()`)],
    [TOUCHES[4]!, source(116, (i) => `        CookbookRow(cookbook: cookbooks[${i}])`)],
    [TOUCHES[5]!, source(148, (i) => `    case route${i}`)],
  ]
  for (let i = 1; i <= 160; i++) files.push([`apps/web/components/feature-${i}/view-${i}.tsx`, `export const View${i} = () => null\n`])
  for (let i = 1; i <= 140; i++) files.push([`apps/ios/Nomnomzz/Screens/Screen${i}/Screen${i}View.swift`, `struct Screen${i}View {}\n`])
  for (let i = 1; i <= 12; i++) files.push([`apps/web/components/marketing/marketing-${i}.tsx`, `export const Marketing${i} = () => null\n`])
  for (const [path, text] of files) {
    await mkdir(dirname(join(repo, path)), { recursive: true })
    await writeFile(join(repo, path), text)
  }
  execFileSync('git', ['init', '-q', repo])
  execFileSync('git', ['-C', repo, 'add', '.'])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])
}
