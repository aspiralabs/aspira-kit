/** Business acceptance belongs in the spec; technical test design belongs in the plan. */
export function specFeatures(markdown: string) {
  let fence: string | undefined
  const text = markdown.split('\n').filter((line) => {
    const match = line.match(/^\s*(`{3,}|~{3,})/)
    if (match?.[1]) {
      if (!fence) fence = match[1]
      else if (match[1][0] === fence[0] && match[1].length >= fence.length) fence = undefined
      return false
    }
    return !fence
  }).join('\n')
  const acceptance = text.match(/^## Acceptance criteria\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/im)?.[1] ?? ''
  const features = acceptance.match(/^### Features\s*\n([\s\S]*?)(?=^### |$(?![\s\S]))/im)?.[1] ?? ''
  const rows = [...features.matchAll(/^\s*- \[ \] (F\d+):\s+(\S.+)$/gm)]
  return { text, features, items: rows.map((row) => ({ id: row[1]!, description: row[2]! })) }
}

export function checkBusinessSpec(markdown: string): string[] {
  const { text, features, items } = specFeatures(markdown)
  const errors: string[] = []
  if (!text.match(/^## Intent\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/im)?.[1]?.trim()) errors.push('Missing or empty ## Intent')
  if (!items.length) errors.push('Features need unchecked F1:, F2: checklist items')
  if (new Set(items.map((item) => item.id)).size !== items.length) errors.push('Duplicate feature IDs')
  // A feature is a top-level bullet; an indented bullet beneath it is part of that feature (KIT-27). A
  // top-level bullet without an unchecked F-number is named, so the writer sees which line to fix.
  const stray = (features.match(/^[-*+]\s+.+$/gm) ?? []).filter((line) => !/^- \[ \] F\d+:\s+\S/.test(line))
  if (stray.length > 0) errors.push(`Every feature must be a top-level "- [ ] F<n>: ..." item (detail may go in indented bullets beneath it); these lines are not: ${stray.map((line) => `"${line.slice(0, 80)}"`).join(', ')}`)
  return errors
}

// ---------------------------------------------------------------------------------------------
// Caps and the scope guard (NOM-79): an XS or S spec keeps at most FEATURE_CAP Features, and a
// Feature the groomed idea never asked for is moved, mechanically, under `## Skipped / Follow-ups`
// instead of failing the run. Nothing is lost: the moved Feature stays readable for the author.
// ---------------------------------------------------------------------------------------------

export const SKIPPED_HEADING = '## Skipped / Follow-ups'

const STOP_WORDS = new Set('about above after again also because been before being below between both cannot could does doing down each from further have having here into itself just more most must other over same should some such than that their them then there these they this those through under until very were what when where which while will with within without would your user users shows show able when only each every page'.split(' '))

/** The significant words of a text: lower case, four letters or more, no stop words, crudely stemmed (recipes and recipe, categories and category match). */
export function significantWords(text: string): Set<string> {
  return new Set([...text.toLowerCase().matchAll(/[a-z][a-z0-9]{3,}/g)].map((match) => match[0]).filter((word) => !STOP_WORDS.has(word)).map((word) => word.replace(/ies$/, 'i').replace(/s$/, '').replace(/e$/, '').replace(/y$/, 'i')))
}

/**
 * Whether a Feature traces to the groomed reference (the idea with its done list and Decisions): it
 * names a decision id (Q3, D2), or shares at least one significant word with it. Deliberately loose:
 * a mechanical guard only moves what plainly has nothing in common with the idea; the critic names
 * the subtler inventions.
 */
export function featureLinked(description: string, reference: string): boolean {
  if (/\b[QD]\d+(?:\.\d+)?\b/.test(description)) return true
  const ref = significantWords(reference)
  return [...significantWords(description)].some((word) => ref.has(word))
}

/** The spec with `lines` appended under `## Skipped / Follow-ups`: added before `## Out of scope` (or at the end), or under an existing section. */
export function addSkipped(spec: string, lines: readonly string[]): string {
  if (!lines.length) return spec
  const existing = spec.match(/^## Skipped \/ Follow-ups[ \t]*$([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m)
  if (existing) {
    const end = existing.index! + existing[0].length
    return `${spec.slice(0, end).replace(/\s*$/, '')}\n${lines.join('\n')}\n\n${spec.slice(end).replace(/^\s*/, '')}`.replace(/\s*$/, '\n')
  }
  const block = `${SKIPPED_HEADING}\n\n${lines.join('\n')}\n\n`
  const outOfScope = spec.match(/^## Out of scope[ \t]*$/m)
  if (outOfScope) return `${spec.slice(0, outOfScope.index!)}${block}${spec.slice(outOfScope.index!)}`
  return `${spec.replace(/\s*$/, '')}\n\n${block}`.replace(/\s*$/, '\n')
}

export type MovedFeature = { id: string; description: string; reason: 'cap' | 'unlinked' }

/**
 * The scope guard: every Feature named in `unlinked`, every Feature that does not trace to `reference`
 * (when one is given), and every Feature past `cap` moves, with its indented detail, from
 * `### Features` to `## Skipped / Follow-ups`. At least one Feature always stays. Pure.
 */
export function guardFeatures(spec: string, options: { cap: number | null; unlinked?: readonly string[]; reference?: string | null }): { spec: string; moved: MovedFeature[] } {
  const { items } = specFeatures(spec)
  if (!items.length) return { spec, moved: [] }
  const unlinked = new Set(options.unlinked ?? [])
  const reasons = new Map<string, MovedFeature['reason']>()
  for (const item of items) if (unlinked.has(item.id) || (options.reference && !featureLinked(item.description, options.reference))) reasons.set(item.id, 'unlinked')
  // Never move every Feature: a spec with none fails its contract. The first stays.
  if (reasons.size === items.length) reasons.delete(items[0]!.id)
  const kept = items.filter((item) => !reasons.has(item.id))
  if (options.cap !== null) for (const item of kept.slice(options.cap)) reasons.set(item.id, 'cap')
  if (!reasons.size) return { spec, moved: [] }
  // Remove each moved Feature's top-level line and the indented lines beneath it.
  const lines = spec.split('\n')
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    const feature = line.match(/^- \[ \] (F\d+):/)
    if (feature) skipping = reasons.has(feature[1]!)
    else if (skipping && !/^\s+\S/.test(line)) skipping = false
    if (!skipping) out.push(line)
  }
  const moved = items.filter((item) => reasons.has(item.id)).map((item) => ({ id: item.id, description: item.description, reason: reasons.get(item.id)! }))
  const why = (reason: MovedFeature['reason']) => (reason === 'cap' ? 'over the Feature cap for this size tier' : 'not traced to the groomed done list or Decisions')
  return { spec: addSkipped(out.join('\n'), moved.map((item) => `- ${item.id}: ${item.description} (${why(item.reason)}; a follow-up for the author)`)), moved }
}
