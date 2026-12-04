// SCOOP-66: `build-feature.sh wait-step`, the one bounded wait for a step or fix report. A background loop that
// watched only step-*.json never ended once the driver renamed the report to .json.accepted, and the session stayed
// alive after the run. The wait returns on either name, times out with exit 124 and a message, and leaves no child
// process behind, whether it ends on its own or is killed.

import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { WAIT_TIMEOUT_SECONDS, waitOf } from '#build-feature/driver.ts'

const exec = promisify(execFile)
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const launcher = join(root, 'skill/aspira-build-feature/scripts/build-feature.sh')
const temps: string[] = []
afterAll(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function stageDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wait-step-'))
  temps.push(dir)
  return dir
}

type Waited = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; ms: number; pgid: number }

/** Run wait-step in its own process group, so whatever it leaves behind is found by that group. */
function waitStep(args: string[], onStart?: (pid: number) => void): Promise<Waited> {
  const started = Date.now()
  const child = spawn('bash', [launcher, 'wait-step', ...args], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  onStart?.(child.pid!)
  return new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, ms: Date.now() - started, pgid: child.pid! })))
}

/** The live processes in a process group (none once the wait and every child it started are gone). */
async function groupMembers(pgid: number): Promise<string[]> {
  await new Promise((resolve) => setTimeout(resolve, 150))
  const { stdout } = await exec('ps', ['-eo', 'pid=,pgid=,stat=,args='])
  return stdout.split('\n').filter((line) => {
    const [, group, stat] = line.trim().split(/\s+/)
    return Number(group) === pgid && !String(stat).startsWith('Z')
  })
}

describe('SCOOP-66: build-feature.sh wait-step', () => {
  it('returns 0 as soon as the report is written', async () => {
    const dir = await stageDir()
    const output = join(dir, 'step-1.json')
    setTimeout(() => void writeFile(output, '{"nonce":"n"}'), 300)
    const waited = await waitStep([output, '--interval', '0.1', '--timeout', '30'])
    expect({ code: waited.code, out: waited.stdout.trim(), fast: waited.ms < 5000, left: await groupMembers(waited.pgid) }).toEqual({ code: 0, out: `ready: ${output}`, fast: true, left: [] })
  })

  it('returns 0 when the report was already accepted (renamed to .json.accepted), the case that hung SCOOP-66', async () => {
    const dir = await stageDir()
    const output = join(dir, 'step-2.json')
    await writeFile(output, '{"nonce":"n"}')
    await rename(output, `${output}.accepted`)
    const waited = await waitStep([output, '--interval', '0.1', '--timeout', '30'])
    expect({ code: waited.code, out: waited.stdout.trim() }).toEqual({ code: 0, out: `ready: ${output}.accepted` })
  })

  it('returns 0 when the report is renamed to .accepted while it waits, before it was ever seen', async () => {
    const dir = await stageDir()
    const output = join(dir, 'step-3.json')
    setTimeout(() => void writeFile(`${output}.accepted`, '{}'), 300)
    const waited = await waitStep([output, '--interval', '0.1', '--timeout', '30'])
    expect({ code: waited.code, accepted: waited.stdout.includes('.accepted') }).toEqual({ code: 0, accepted: true })
  })

  it('does not take an empty report as written', async () => {
    const dir = await stageDir()
    const output = join(dir, 'step-4.json')
    await writeFile(output, '')
    const waited = await waitStep([output, '--interval', '0.1', '--timeout', '1'])
    expect(waited.code).toBe(124)
  })

  it('times out with exit 124 and a message naming the file, and leaves no child behind', async () => {
    const dir = await stageDir()
    const output = join(dir, 'step-5.json')
    const waited = await waitStep([output, '--interval', '0.2', '--timeout', '1'])
    expect({ code: waited.code, message: waited.stderr.includes(`timed out after 1s waiting for ${output}`), bounded: waited.ms < 6000, left: await groupMembers(waited.pgid) }).toEqual({ code: 124, message: true, bounded: true, left: [] })
  })

  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('reaps its sleep when it gets %s: no process of its group survives', async (signal) => {
    const dir = await stageDir()
    const output = join(dir, 'step-6.json')
    let pid = 0
    const pending = waitStep([output, '--interval', '30', '--timeout', '600'], (started) => (pid = started))
    await new Promise((resolve) => setTimeout(resolve, 400))
    process.kill(pid, signal)
    const waited = await pending
    expect({ exited: waited.code !== null && waited.code !== 0, left: await groupMembers(waited.pgid) }).toEqual({ exited: true, left: [] })
  })

  it('stops when the session it waits for is gone (--parent)', async () => {
    const dir = await stageDir()
    const parent = spawn('sleep', ['0.3'])
    const waited = await waitStep([join(dir, 'step-7.json'), '--interval', '0.1', '--timeout', '30', '--parent', String(parent.pid)])
    expect({ code: waited.code, gone: waited.stderr.includes('is gone') }).toEqual({ code: 125, gone: true })
  })

  it('refuses a bad timeout, and the driver prints the bounded command on every step and fix stage', async () => {
    const refused = await exec('bash', [launcher, 'wait-step', '/tmp/x.json', '--timeout', '0']).then(() => 0, (error: { code: number }) => error.code)
    const driver = await readFile(join(root, 'src/driver.ts'), 'utf8')
    expect({ refused, wait: waitOf('/w/stages/step-n.json'), printed: driver.includes("wait: waitOf(output)") }).toEqual({
      refused: 1,
      wait: { command: `~/.claude/skills/aspira-build-feature/scripts/build-feature.sh wait-step /w/stages/step-n.json --timeout ${WAIT_TIMEOUT_SECONDS}`, timeoutSeconds: WAIT_TIMEOUT_SECONDS },
      printed: true,
    })
  })
})
