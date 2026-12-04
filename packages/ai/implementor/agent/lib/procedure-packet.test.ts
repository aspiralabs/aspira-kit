// The orchestrator's procedure packet (SCOOP-66 speed), against the real procedure: every stage keeps the hard
// rules and the sections it works under, verbatim; a section it references is either in the packet or named
// with the file; the cloud steps of instructions.md are left out and the local report rules kept.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { RESEARCH_RULE } from '@aspiralabs/ai/common/lib/research-rule'
import { PINNED_RULES, PINNED_SKILL_RULES } from '../../scripts/pinned-rules.ts'
import { ALWAYS_ON, DISCIPLINE, headingMatches, localInstructions, procedurePacket, procedureSections, subsection } from './procedure-packet.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const PROCEDURE = 'agent/skills/aspira-implementor/SKILL.md'
const procedure = readFileSync(join(root, PROCEDURE), 'utf8')
const instructions = readFileSync(join(root, 'agent/instructions.md'), 'utf8')

/** The sections each orchestrator stage of local.ts names (plan; parallelize for a reviewed plan and after a drafted one; wave-commit; verification). */
const STAGES: Record<string, (number | string)[]> = {
  plan: ['Run to completion', 1, 2, 3],
  'parallelize (reviewed plan)': ['Run to completion', 1, 2, 4],
  'parallelize (drafted plan)': [4],
  'wave-commit': [5, 7],
  verification: [6, 7],
}

/** The hard rules no stage may lose: tests first, no suppressions, the Never list, building it right. */
const HARD = ['Write implementation before its tests, or move on while a test is red.', 'Never get to green by adding `eslint-disable`', 'they must fail for the reason the plan predicts', 'never edit linter or test config to make a failure go away', 'Do not stop to ask for confirmation, approval of the plan or permission to continue', '**Design system first.**']

describe('procedureSections', () => {
  it('splits at ## headings outside fences: the progress log template stays inside section 7', () => {
    const { intro, sections } = procedureSections(procedure)
    expect(intro.startsWith('# Aspira implement')).toBe(true)
    expect(intro).not.toContain('name: aspira-implementor')
    const seven = sections.find((s) => headingMatches(s.heading, 7))!
    expect(seven.text).toContain('## Proposed Slop Repo entries')
    expect(sections.map((s) => s.heading)).not.toContain('## What it fixed')
    // Every byte of the procedure after the front matter is in the intro or a section.
    expect([intro, ...sections.map((s) => s.text)].join('').replace(/\s/g, '')).toBe(procedure.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/\s/g, ''))
  })

  it('cuts a ### subsection to the next ###', () => {
    const five = procedureSections(procedure).sections.find((s) => headingMatches(s.heading, 5))!
    const discipline = subsection(five.text, DISCIPLINE)!
    expect(discipline.startsWith(DISCIPLINE)).toBe(true)
    expect(discipline).toContain('Never get to green')
    expect(discipline).not.toContain('### Running a wave with workers')
  })
})

describe.each(Object.entries(STAGES))('the %s packet', (_stage, wanted) => {
  const packet = procedurePacket(procedure, wanted, PROCEDURE)
  const { sections } = procedureSections(procedure)

  it('carries every section it names and every always-on section verbatim, and the intro', () => {
    for (const section of sections.filter((s) => [...ALWAYS_ON, ...wanted].some((w) => headingMatches(s.heading, w)))) expect(packet.text).toContain(section.text)
    expect(packet.text).toContain(procedureSections(procedure).intro)
  })

  it('keeps every hard rule, the task discipline included', () => {
    for (const rule of HARD) expect(packet.text).toContain(rule)
    expect(packet.text).toContain(DISCIPLINE)
  })

  it('names every section it leaves out with the file, so a "section N" reference can always be followed', () => {
    for (const ref of new Set([...packet.text.matchAll(/\bsection (\d)\b/g)].map((m) => Number(m[1])))) {
      const heading = sections.find((s) => headingMatches(s.heading, ref))!.heading
      expect(packet.included.includes(heading) || packet.text.includes(`"${heading}"`)).toBe(true)
    }
    expect(packet.included.length + packet.omitted.length).toBe(sections.length)
    if (packet.omitted.length > 0) expect(packet.text).toContain(`Each is in ${PROCEDURE}`)
  })

  it('is well under the whole procedure', () => {
    expect(packet.text.length).toBeLessThan(procedure.length * 0.7)
  })

  it('keeps every pinned procedure rule of the sections it carries', () => {
    for (const { phrase } of PINNED_RULES.filter((r) => r.file === PROCEDURE)) {
      const home = sections.find((s) => s.text.includes(phrase))
      if (home !== undefined && packet.included.includes(home.heading)) expect(packet.text).toContain(phrase)
    }
  })
})

describe('localInstructions', () => {
  const local = localInstructions(instructions, RESEARCH_RULE)

  it('leaves out the cloud steps and the research section the header already carries, and says so', () => {
    for (const cloud of ['Call `load_skill`', 'Call `checkout-repo` once', 'call `publish-branch` once', '## Research']) expect(local).not.toContain(cloud)
    expect(local).toContain('numbered steps are left out')
  })

  it('keeps the report, decision and board rules', () => {
    for (const { phrase } of PINNED_SKILL_RULES.filter((r) => r.file === 'agent/instructions.md')) expect(local).toContain(phrase)
    expect(local).toContain('do not move the card yourself')
    expect(local).toContain('## Decisions section were decided by the author')
  })

  it('keeps a Research section that is not the shared rule', () => {
    expect(localInstructions('Intro.\n\n## Research\n\nSomething else entirely.\n', RESEARCH_RULE)).toContain('Something else entirely.')
  })
})
