import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

/**
 * What proves a directory is one this helper wrote: the report file it holds (default `trace/review.json`; the groomer passes `trace/groom.json`).
 * `placeholders` (KIT-96): files a pull may have put there that hold nothing a person wrote (an empty page, the
 * board's "No plan yet." placeholder), each with the test that tells; like a carried file, one that passes it is
 * never a reason to refuse the directory, and the previous directory is still kept under trace/history.
 */
export type ArtifactOptions = { marker?: string; placeholders?: Record<string, (text: string) => boolean> }

/**
 * Files a --local session writes into the export directory before the call that exports (the session
 * usage report, KIT-19 F9): carried into the new report so the driver reads it after the export, never
 * left only in trace/history, and never a reason to refuse the directory (KIT-85).
 */
export const CARRIED_FILES = ['trace/session-usage.json']

/** True when every file under `dir` is a carried file or a placeholder: the session's own or a pulled empty page, not a person's. */
async function onlyCarried(dir: string, placeholders: Record<string, (text: string) => boolean> = {}): Promise<boolean> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) continue
    const name = relative(dir, join(entry.parentPath, entry.name))
    if (CARRIED_FILES.includes(name)) continue
    const placeholder = placeholders[name]
    if (placeholder === undefined || !placeholder(await readFile(join(dir, name), 'utf8'))) return false
  }
  return true
}

/** Publish a complete report directory; keep the last report if writing fails. */
export async function writeArtifacts(outputDir: string, files: Record<string, string>, finalize?: () => Record<string, string>, options: ArtifactOptions = {}) {
  const marker = options.marker ?? 'trace/review.json'
  const dir = resolve(outputDir)
  await mkdir(dirname(dir), { recursive: true })
  const lock = `${dir}.lock`
  await mkdir(lock).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') throw new Error(`Another review is publishing to ${dir}`)
    throw error
  })
  let staging: string | undefined
  let previous: string | undefined
  try {
    const existing = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (existing) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error(`Output is not a review directory: ${dir}`)
      const report = await readFile(resolve(dir, marker), 'utf8').catch(() => readFile(resolve(dir, basename(marker)), 'utf8').catch(() => ''))
      if (!report && !(await onlyCarried(dir, options.placeholders))) throw new Error(`Refusing to replace a directory without ${marker}: ${dir}`)
    }
    staging = await mkdtemp(resolve(dirname(dir), `.${basename(dir)}-`))
    async function write(batch: Record<string, string>) {
      await Promise.all(Object.entries(batch).map(async ([name, content]) => {
        const target = resolve(staging!, name)
        if (!target.startsWith(`${staging}/`)) throw new Error(`Invalid artifact path: ${name}`)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content, 'utf8')
      }))
    }
    // A carried file first, so the run's own files win when they name it too.
    for (const name of CARRIED_FILES) {
      const carried = existing ? await readFile(resolve(dir, name), 'utf8').catch(() => null) : null
      if (carried !== null) await write({ [name]: carried })
    }
    await write(files)
    if (finalize) await write(finalize())
    if (existing) {
      const history = resolve(staging, 'trace/history')
      await mkdir(history, { recursive: true })
      previous = await mkdtemp(`${history}/run-`)
      await rename(dir, previous)
    }
    try { await rename(staging, dir) }
    catch (error) {
      if (previous) await rename(previous, dir)
      throw error
    }
    staging = undefined
    return dir
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
    await rm(lock, { recursive: true, force: true })
  }
}
