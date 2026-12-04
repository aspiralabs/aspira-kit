import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeArtifacts } from './artifacts'
import { isPlanPlaceholder, PLAN_EXPORT_PLACEHOLDERS, PLAN_PLACEHOLDER } from './plan'

// The file system is the boundary: every case writes real folders under a temp directory.

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'artifacts-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const GROOM = { marker: 'trace/groom.json' }

describe('writeArtifacts with an own-directory marker', () => {
  it('replaces a folder holding the marker it is given and archives the previous run under trace/history/run-*', async () => {
    const output = join(root, 'groom')
    await writeArtifacts(output, { 'trace/groom.json': '{"round":1}\n', 'run-analysis.md': 'first run\n' }, undefined, GROOM)
    await writeArtifacts(output, { 'trace/groom.json': '{"round":2}\n', 'run-analysis.md': 'second run\n' }, undefined, GROOM)
    expect(await readFile(join(output, 'trace/groom.json'), 'utf8')).toBe('{"round":2}\n')
    const runs = (await readdir(join(output, 'trace/history'))).filter((name) => name.startsWith('run-'))
    expect(runs).toHaveLength(1)
    expect(await readFile(join(output, 'trace/history', runs[0]!, 'trace/groom.json'), 'utf8')).toBe('{"round":1}\n')
    expect(await readFile(join(output, 'trace/history', runs[0]!, 'run-analysis.md'), 'utf8')).toBe('first run\n')
  })

  it('refuses a folder without that marker and leaves it as it was', async () => {
    const output = join(root, 'groom')
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'notes.md'), 'a person\'s notes\n')
    await expect(writeArtifacts(output, { 'trace/groom.json': '{}\n' }, undefined, GROOM)).rejects.toThrow('Refusing to replace a directory without trace/groom.json')
    expect(await readdir(output)).toEqual(['notes.md'])
  })

  it('the default marker still refuses a folder that holds only trace/groom.json', async () => {
    const output = join(root, 'review')
    await mkdir(join(output, 'trace'), { recursive: true })
    await writeFile(join(output, 'trace/groom.json'), '{}\n')
    await expect(writeArtifacts(output, { 'trace/review.json': '{}\n' })).rejects.toThrow('Refusing to replace a directory without trace/review.json')
  })
})

// KIT-85: the --local session writes trace/session-usage.json into the export before the export call.
describe('writeArtifacts carries the session usage report', () => {
  const usage = '{"runId":"run-1","subagents":[]}\n'

  it('exports into a folder that holds only the session usage report, and keeps the report', async () => {
    const output = join(root, 'plan.review')
    await mkdir(join(output, 'trace'), { recursive: true })
    await writeFile(join(output, 'trace/session-usage.json'), usage)
    await writeArtifacts(output, { 'trace/review.json': '{}\n' })
    expect(await readFile(join(output, 'trace/session-usage.json'), 'utf8')).toBe(usage)
    expect(await readFile(join(output, 'trace/review.json'), 'utf8')).toBe('{}\n')
  })

  it('on a rerun keeps the report in the new export, not only in trace/history', async () => {
    const output = join(root, 'plan.review')
    await writeArtifacts(output, { 'trace/review.json': '{"run":1}\n' })
    await writeFile(join(output, 'trace/session-usage.json'), usage)
    await writeArtifacts(output, { 'trace/review.json': '{"run":2}\n' })
    expect(await readFile(join(output, 'trace/session-usage.json'), 'utf8')).toBe(usage)
    expect(await readFile(join(output, 'trace/review.json'), 'utf8')).toBe('{"run":2}\n')
  })

  it('still refuses a folder that holds a person\'s file beside the report', async () => {
    const output = join(root, 'plan.review')
    await mkdir(join(output, 'trace'), { recursive: true })
    await writeFile(join(output, 'trace/session-usage.json'), usage)
    await writeFile(join(output, 'notes.md'), 'a person\'s notes\n')
    await expect(writeArtifacts(output, { 'trace/review.json': '{}\n' })).rejects.toThrow('Refusing to replace a directory without trace/review.json')
  })
})

// KIT-96: NOM-11's Plan page was only the board's placeholder; pulled into plan.review/plan.reviewed.md with
// no review record, it made every planner export refuse the directory after the planner's whole run.
describe('writeArtifacts with placeholders (KIT-96)', () => {
  const PLAN = { placeholders: PLAN_EXPORT_PLACEHOLDERS }

  it.each([
    ['the board placeholder', `${PLAN_PLACEHOLDER}\n`],
    ['the placeholder under a # Plan title', `# Plan\n\n_${PLAN_PLACEHOLDER}_\n`],
    ['an empty page', ''],
    ['a whitespace-only page', '  \n\n\t\n'],
  ])('replaces a pulled Plan page that is %s and has no review record, and keeps it under trace/history', async (_name, text) => {
    const output = join(root, 'plan.review')
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'plan.reviewed.md'), text)
    await writeArtifacts(output, { 'plan.reviewed.md': '# Implementation plan\n', 'trace/review.json': '{"status":"ready"}\n' }, undefined, PLAN)
    expect(await readFile(join(output, 'plan.reviewed.md'), 'utf8')).toBe('# Implementation plan\n')
    const runs = (await readdir(join(output, 'trace/history'))).filter((name) => name.startsWith('run-'))
    expect(await readFile(join(output, 'trace/history', runs[0]!, 'plan.reviewed.md'), 'utf8')).toBe(text)
  })

  it('still refuses a Plan page with real content and no review record, and leaves it as it was', async () => {
    const output = join(root, 'plan.review')
    await mkdir(output, { recursive: true })
    const real = '# Plan\n\n- P1: Add the export script.\n'
    await writeFile(join(output, 'plan.reviewed.md'), real)
    await expect(writeArtifacts(output, { 'trace/review.json': '{}\n' }, undefined, PLAN)).rejects.toThrow('Refusing to replace a directory without trace/review.json')
    expect(await readFile(join(output, 'plan.reviewed.md'), 'utf8')).toBe(real)
  })

  it('still refuses a placeholder beside a person\'s file, and without the option', async () => {
    const output = join(root, 'plan.review')
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'plan.reviewed.md'), PLAN_PLACEHOLDER)
    await expect(writeArtifacts(output, { 'trace/review.json': '{}\n' })).rejects.toThrow('Refusing to replace a directory without trace/review.json')
    await writeFile(join(output, 'notes.md'), 'a person\'s notes\n')
    await expect(writeArtifacts(output, { 'trace/review.json': '{}\n' }, undefined, PLAN)).rejects.toThrow('Refusing to replace a directory without trace/review.json')
  })

  it('tells the placeholder from a plan', () => {
    expect([isPlanPlaceholder(PLAN_PLACEHOLDER), isPlanPlaceholder('# Plan\n'), isPlanPlaceholder('No plan yet. Draft: add the script.')]).toEqual([true, true, false])
  })
})
