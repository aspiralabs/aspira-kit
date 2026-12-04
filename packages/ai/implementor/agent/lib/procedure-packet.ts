// The orchestrator's procedure packet (SCOOP-66 speed). Every orchestrator stage of a --local run used to embed
// the whole procedure (32 KB) and the cloud instructions, about 44 KB a prompt, for every wave. A stage now
// carries the procedure's intro, the always-on sections (Run to completion, the task discipline, Building it
// right, Never) and only the sections it works under, verbatim, with every other section named so the session
// can open the file for one. The text is cut from the agent's own file when the step runs; nothing is restated.

/** One `## ` section of the procedure: its heading line and its text (heading included), up to the next `## `. */
export type ProcedureSection = { heading: string; text: string }

/** Sections every orchestrator stage carries, whatever it does: the hard rules. */
export const ALWAYS_ON = ['Run to completion', 'Building it right', 'Never'] as const
/** The task discipline (tests first, green without suppressions), carried on its own when section 5 is not in the stage. */
export const DISCIPLINE = '### Discipline for every task'

/** The procedure split at its `## ` headings, outside fenced blocks (the progress log template has `## ` lines in a fence). */
export function procedureSections(procedure: string): { intro: string; sections: ProcedureSection[] } {
  const body = procedure.replace(/^---\n[\s\S]*?\n---\n/, '')
  const lines = body.split('\n')
  const starts: number[] = []
  let fenced = false
  lines.forEach((line, index) => {
    if (/^```/.test(line)) fenced = !fenced
    else if (!fenced && /^## /.test(line)) starts.push(index)
  })
  const intro = lines.slice(0, starts[0] ?? lines.length).join('\n').trim()
  const sections = starts.map((start, i) => {
    const text = lines.slice(start, starts[i + 1] ?? lines.length).join('\n').trimEnd()
    return { heading: lines[start]!, text }
  })
  return { intro, sections }
}

/** Whether a heading is the section a stage names: `5` matches `## 5. Execute`, a title matches `## <title>`. */
export const headingMatches = (heading: string, section: number | string): boolean => (typeof section === 'number' ? heading.startsWith(`## ${section}. `) : heading.trim() === `## ${section}`)

/** The `### ` subsection of a section, from its heading to the next `### ` or the section's end; null when absent. */
export function subsection(text: string, prefix: string): string | null {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.startsWith(prefix))
  if (start < 0) return null
  const end = lines.findIndex((line, index) => index > start && /^### /.test(line))
  return lines.slice(start, end < 0 ? lines.length : end).join('\n').trimEnd()
}

/**
 * The packet: the intro, then in the procedure's own order every always-on section and every section the
 * stage names, verbatim; the task discipline from section 5 when section 5 itself is not included; and a
 * closing line naming each section left out, with the file, so a reference to one can be followed.
 */
export function procedurePacket(procedure: string, wanted: readonly (number | string)[], file: string): { text: string; included: string[]; omitted: string[] } {
  const { intro, sections } = procedureSections(procedure)
  const keep = (heading: string) => [...ALWAYS_ON, ...wanted].some((section) => headingMatches(heading, section))
  const included = sections.filter((section) => keep(section.heading))
  const omitted = sections.filter((section) => !keep(section.heading))
  const parts = [intro]
  const execute = sections.find((section) => headingMatches(section.heading, 5))
  const discipline = execute === undefined || included.includes(execute) ? null : subsection(execute.text, DISCIPLINE)
  // In the procedure's own order; section 5, when not wanted, contributes only its task discipline.
  for (const section of sections) {
    if (included.includes(section)) parts.push(section.text)
    else if (section === execute && discipline !== null) parts.push(`${section.heading} (only its task discipline here; the rest of the section is another stage's)\n\n${discipline}`)
  }
  if (omitted.length > 0) parts.push(`(Not in this stage, by the driver's choice: ${omitted.map((section) => `"${section.heading}"`).join(', ')}. Each is in ${file}; open it with the Read tool only when this stage needs one.)`)
  return { text: parts.join('\n\n'), included: included.map((section) => section.heading), omitted: omitted.map((section) => section.heading) }
}

/**
 * The agent instructions for a --local stage: the cloud steps (the numbered list after "When you receive a build
 * request:", load_skill, checkout-repo, load-knowledge, publish-branch) are the driver's work here, and the
 * `## Research` section is the research rule the stage header already carries verbatim, so both are left out,
 * said so in one line. The report and decision rules stay.
 */
export function localInstructions(instructions: string, researchRule: string): string {
  const lines = instructions.split('\n')
  const out: string[] = []
  let skipping = false
  let dropped = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (line.trim() === 'When you receive a build request:') {
      skipping = true
      dropped = true
      continue
    }
    if (skipping) {
      if (/^\d+\. /.test(line) || line.trim() === '') continue
      skipping = false
    }
    if (line.trim() === '## Research') {
      const end = lines.findIndex((next, index) => index > i && /^## /.test(next))
      const body = lines.slice(i + 1, end < 0 ? lines.length : end).join('\n')
      if (body.includes(researchRule.slice(0, 60))) {
        i = (end < 0 ? lines.length : end) - 1
        continue
      }
    }
    out.push(line)
  }
  const note = dropped ? ['', '(The cloud run\'s numbered steps are left out: in --local the driver loads the rules, the session works on the local checkout, and nothing is published.)'] : []
  return [...out.join('\n').trimEnd().split('\n'), ...note].join('\n')
}
