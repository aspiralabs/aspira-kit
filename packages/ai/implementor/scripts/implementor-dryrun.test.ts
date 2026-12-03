// The SCOOP-66 dry run runs: it drives the old and the new runLocal through both fixtures with no model call and
// prints the before/after table. `--before HEAD` keeps it working in a shallow clone (CI).
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const loader = join(root, '../node_modules/amaro/dist/register-strip.mjs')

it('prints the before/after table for the SCOOP-66-like and S fixtures', async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['NOTION_TOKEN', 'NOTION_API_KEY', 'AI_GATEWAY_API_KEY', 'KNOWLEDGE_PAGE'].includes(name)))
  const { stdout } = await promisify(execFile)('node', ['--import', loader, '--experimental-strip-types', join(root, 'scripts/implementor-dryrun.ts'), '--before', 'HEAD'], { cwd: root, env, maxBuffer: 8 * 1024 * 1024 })
  for (const line of ['## SCOOP-66-like (M, 13 tasks): 13 tasks in 6 waves (1 parallel, max 4 lanes; 5 orchestrator-only)', '## S (5 tasks)', 'orchestrator total', 'worker prompts total', 'local round trips', 'suite-wide runs', 'as a build-feature step', 'targeted wave cmds']) expect(stdout).toContain(line)
  // The new run: one stage for wave 1 and the single-lane chain after it, and no suite-wide run inside a wave.
  expect(stdout).toMatch(/wave-1 +[^\n]*\(waves 1-6\)/)
  expect(stdout).toMatch(/suite-wide runs +\d+ \(per wave \+ end\) +\d+ \(0 in waves \+ end\)/)
}, 120_000)
