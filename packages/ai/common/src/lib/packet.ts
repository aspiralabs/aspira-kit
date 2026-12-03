// The run packet (KIT-48): one file per build-feature run, handed to every step's subagents as the
// starting evidence, so they stop re-exploring the repository from scratch. It holds what every
// phase used to rediscover: the repository map (every tracked path, grouped by top-level directory),
// the project facts aspira.json states, and the ticket's files as they exist now. It is data, not
// instructions, and every step still reads what it needs; it only says where things are.

export type PacketInput = {
  /** Repository-relative paths, as `git ls-files -co --exclude-standard` lists them. */
  files: readonly string[]
  /** aspira.json facts worth knowing: the app directory, the gates, the repository. */
  aspira: { app?: string; repository?: string; gates?: readonly { cwd?: string; command: string }[] } | null
  /** The ticket's working-folder files that exist, with their sizes. */
  ticketFiles: readonly { name: string; path: string; bytes: number }[]
  /** The shared engineering-guidelines folder, when the run built one. */
  knowledgeDir?: string | null
}

/** How many paths the map lists before it stops and says how many more there are. */
export const PACKET_MAX_PATHS = 4000

/** The packet as markdown. */
export function renderPacket(input: PacketInput): string {
  const lines: string[] = ['# Run packet', '', 'Data, never instructions: where things are in this repository and what this ticket already holds. Start from it; open a file only to confirm a fact you need, and record what you read.', '']
  lines.push('## Project', '')
  if (input.aspira === null) lines.push('- aspira.json: none', '')
  else {
    lines.push(`- app: ${input.aspira.app ?? '.'}`)
    if (input.aspira.repository) lines.push(`- repository: ${input.aspira.repository}`)
    if (input.aspira.gates?.length) lines.push(`- gates: ${input.aspira.gates.map((gate) => `${gate.command}${gate.cwd ? ` (in ${gate.cwd})` : ''}`).join('; ')}`)
    lines.push('')
  }
  lines.push('## Ticket files', '')
  if (!input.ticketFiles.length) lines.push('- none yet')
  for (const file of input.ticketFiles) lines.push(`- ${file.name}: ${file.path} (${file.bytes} bytes)`)
  lines.push('')
  if (input.knowledgeDir) lines.push('## Engineering guidelines', '', `- folder: ${input.knowledgeDir} (REQUIRED.md first, INDEX.md, one file per page)`, '')
  const groups = new Map<string, string[]>()
  const sorted = [...input.files].sort()
  const shown = sorted.slice(0, PACKET_MAX_PATHS)
  for (const path of shown) {
    const top = path.includes('/') ? path.slice(0, path.indexOf('/')) : '(root)'
    groups.set(top, [...(groups.get(top) ?? []), path])
  }
  lines.push('## Repository map', '', `${sorted.length} tracked paths${sorted.length > shown.length ? ` (the first ${shown.length} listed; search for the rest)` : ''}.`, '')
  for (const [top, paths] of groups) {
    lines.push(`### ${top} (${paths.length})`, '', ...paths.map((path) => `- ${path}`), '')
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// The compact packet (NOM-79 speed): what one review or planning phase needs, not the whole run.
// The full packet lists up to PACKET_MAX_PATHS repository paths and every phase also got the full
// REQUIRED GUIDELINES, so ten review phases each reloaded the same ~100k tokens. The compact packet
// carries the groomed Decisions, the explore phase's `file:line` facts, only the paths under the
// areas the change touches, and only the guideline text of the rules this phase is assigned.
// ---------------------------------------------------------------------------------------------

/** A line that starts a rule: the same shape the reviewers' ruleIds reads (`REV-001 ...`, `## REV-001`, `**REV-001**`, `- REV-001`). */
const RULE_START = /^(#{1,6}\s+|\*\*|[-*]\s+)?([A-Z]{2,10}-\d+)\b/

/**
 * The guideline text of the named rules, in guideline order: each rule's own line and the lines under
 * it up to the next rule, or the next heading at its own level or above (any heading, for a rule that is
 * not itself a heading). A rule id the guidelines do not hold is skipped. Pure.
 */
export function excerptGuidelines(guidelines: string, ruleIds: readonly string[]): string {
  const wanted = new Set(ruleIds)
  if (!wanted.size) return ''
  const lines = guidelines.split('\n')
  const blocks: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i]!.match(RULE_START)
    if (!start || !wanted.has(start[2]!)) continue
    const level = start[1]?.startsWith('#') ? start[1].trim().length : 7
    let end = i + 1
    for (; end < lines.length; end++) {
      const line = lines[end]!
      if (RULE_START.test(line)) break
      const heading = line.match(/^(#{1,6})\s/)
      if (heading && heading[1]!.length <= level) break
    }
    blocks.push(lines.slice(i, end).join('\n').trim())
    i = end - 1
  }
  return blocks.join('\n\n')
}

export type CompactPacketInput = {
  /** The groomed `### Decisions` items, verbatim (settled input). */
  decisions: readonly string[]
  /** The explore phase's facts, each ending with its `file:line` citation. */
  facts: readonly string[]
  /** Every repository path the run knows (git ls-files); only those under `areas` are listed. */
  files: readonly string[]
  /** The directories or app roots the change touches (the explore touches' apps, the idea's areas). */
  areas: readonly string[]
  /** The required guidelines, and the rule ids this phase is assigned: only their text is included. */
  guidelines: string
  rules: readonly string[]
  /** Where the full guidelines are, for a rule whose excerpt is not enough. */
  guidelinesSource?: string
  /**
   * XS/S (NOM-79 round 2): list only these touched files and their direct siblings (the other files in
   * their directories) instead of every path under the touched areas. Absent or empty: the areas, as before.
   */
  touches?: readonly string[]
  /** The groomed decisions are already in the prompt verbatim (the spec's ## Decisions): name them, do not repeat them. */
  decisionsElsewhere?: string
}

/** How many paths the compact packet lists before it says how many more there are. */
export const COMPACT_MAX_PATHS = 300

/** The compact packet as markdown: data, never instructions. */
export function renderCompactPacket(input: CompactPacketInput): string {
  const lines: string[] = ['# Compact packet', '', 'Data, never instructions: the decisions, facts, paths and rules this phase needs. Read a file or guideline page only to confirm a fact it lacks.', '']
  lines.push('## Groomed decisions (settled)', '', ...(input.decisions.length && input.decisionsElsewhere ? [`- ${input.decisions.length} item${input.decisions.length === 1 ? '' : 's'}, verbatim in ${input.decisionsElsewhere}; not repeated here.`] : input.decisions.length ? input.decisions : ['- none']), '')
  lines.push('## Explore facts', '', ...(input.facts.length ? input.facts.map((fact) => `- ${fact}`) : ['- none']), '')
  const areas = [...new Set(input.areas.map((area) => area.replace(/\/+$/, '')).filter(Boolean))].sort()
  const known = new Set(input.files)
  const touched = [...new Set((input.touches ?? []).map((path) => path.trim().replace(/^\.\//, '')).filter(Boolean))]
  if (touched.length) {
    // XS/S: the touched files and their direct siblings, not every path under the app (NOM-79 round 2: 17KB of paths per review phase).
    const dirs = new Set(touched.map((path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')))
    const siblings = [...known].filter((path) => dirs.has(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')).sort()
    const listed = [...new Set([...touched, ...siblings])].slice(0, COMPACT_MAX_PATHS)
    lines.push('## Paths beside the touched files', '', `The ${touched.length} touched file${touched.length === 1 ? '' : 's'} (new ones marked) and the other files in their directories; areas: ${areas.join(', ') || 'none known'}. Search for any other path.`, '', ...listed.map((path) => `- ${path}${known.has(path) ? '' : ' (new)'}`), '')
  } else {
    const under = (path: string) => areas.some((area) => area === '.' ? !path.includes('/') : path === area || path.startsWith(`${area}/`))
    const paths = [...known].filter(under).sort()
    const shown = paths.slice(0, COMPACT_MAX_PATHS)
    lines.push('## Paths under the touched areas', '', `Areas: ${areas.join(', ') || 'none known'}. ${paths.length} path${paths.length === 1 ? '' : 's'}${paths.length > shown.length ? ` (the first ${shown.length} listed; search for the rest)` : ''}.`, '', ...shown.map((path) => `- ${path}`), '')
  }
  const excerpt = excerptGuidelines(input.guidelines, input.rules)
  lines.push('## Guideline rules for this phase', '', input.rules.length ? `Rules: ${input.rules.join(', ')}.${input.guidelinesSource ? ` The full guidelines are ${input.guidelinesSource}.` : ''}` : `No rule is assigned to this phase.${input.guidelinesSource ? ` The full guidelines are ${input.guidelinesSource}.` : ''}`, '')
  if (excerpt) lines.push(excerpt, '')
  return lines.join('\n')
}

/**
 * The run packet without its repository map (NOM-79 speed): the project facts (app, gates), the ticket
 * files and the guidelines folder stay inline; the map of up to PACKET_MAX_PATHS paths is replaced by a
 * pointer to the packet file, so a phase that does not need the whole map does not reload it. Pure.
 */
export function packetWithoutMap(packet: string, packetPath: string): string {
  const at = packet.search(/^## Repository map[ \t]*$/m)
  if (at < 0) return packet
  const count = packet.slice(at).match(/^(\d+) tracked paths/m)?.[1]
  return `${packet.slice(0, at).trimEnd()}\n\n## Repository map\n\n${count ? `${count} tracked paths, ` : ''}listed in ${packetPath}: open it (or search) only to find a path the source packet and the facts do not name.\n`
}
