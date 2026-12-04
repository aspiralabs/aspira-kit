// SCOOP-66: `/aspira-pr-reviewer <ticket> --pr <url>`. When build-feature stopped before it opened the PR, or the PR
// was opened by hand, the reviewer used to refuse ("its PR property is not set"). With --pr it validates the URL, sets
// the card's PR, moves the card to In Review: Implementation from an earlier implementation column, and goes on to the
// review. Without --pr the gate is exactly as before. The board is an in-memory stand-in (TEST-007): no Notion call.

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BoardWithPageMarkdown, Ticket } from './board'
import { beforeRun } from './ticket-driver'
import { FlowRefused, localBoardStep, readTicketMd, startFlow } from './ticket-flow'
import { PR_HANDOFF_FROM, TICKET_FILE, checkGate, parsePrUrl, renderTicketMd, type BoardAction } from './ticket'

const BOARD = 'https://www.notion.so/d9e768e6e79643118781b4e393d4a4a6?v=1'
const URL = 'https://www.notion.so/Explore-pagination-3ec3e59b22588102becfce78d66142e1'
const PR = 'https://github.com/aspiralabs/scoopline/pull/56'
const ticket = (status: string, pr?: string) => ({ id: 'SCOOP-66', title: 'Route planner', status, type: 'Feature', ...(pr === undefined ? {} : { pr }) })

type Fake = BoardWithPageMarkdown & { status: string; props: Record<string, string>; calls: string[] }
function fakeBoard(status: string, pr = ''): Fake {
  const state = {
    status,
    props: { Dev: 'Someone', PR: pr } as Record<string, string>,
    calls: [] as string[],
    async resolveTicket(ref: string): Promise<Ticket> {
      state.calls.push(`resolve ${ref}`)
      return { id: 'SCOOP-66', number: 66, pageId: 'page-66', title: 'Route planner', url: URL, status: state.status, type: 'Feature', priority: undefined, area: [], dev: state.props.Dev || undefined, pr: state.props.PR || undefined, version: undefined, lastEditedAt: '2026-12-01T00:00:00.000Z', idea: 'Plan routes.\n', pages: {} } as unknown as Ticket
    },
    async moveTicket(_page: unknown, from: string, to: string) {
      state.calls.push(`move ${from} -> ${to}`)
      if (state.status !== from) throw new Error(`not in ${from}`)
      state.status = to
      return { id: 'SCOOP-66', before: from, after: to }
    },
    async setProperty(_page: unknown, name: string, value: string) {
      state.calls.push(`set ${name}=${value}`)
      state.props[name] = value
    },
    async pullPage() {
      return undefined
    },
    async pageMarkdown() {
      return { markdown: '', truncated: false }
    },
  }
  return state as unknown as Fake
}

let repo: string
beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), 'pr-handoff-')))
  await writeFile(join(repo, 'aspira.json'), JSON.stringify({ board: BOARD }))
})
afterEach(async () => {
  await rm(repo, { recursive: true, force: true })
})
const folder = () => join(repo, '.work', 'scoop-66-route-planner')

describe('parsePrUrl: a GitHub pull request URL, normalized', () => {
  it.each([
    [PR, PR],
    [`${PR}/`, PR],
    [`${PR}/files`, PR],
    [`${PR}?w=1#discussion`, PR],
    ['https://www.github.com/aspiralabs/scoopline/pull/56', PR],
  ])('accepts %s', (value, expected) => expect(parsePrUrl(value)).toBe(expected))

  it.each(['aspiralabs/scoopline#56', 'http://github.com/a/b/pull/1', 'https://github.com/a/b/issues/1', 'https://gitlab.com/a/b/pull/1', 'https://github.com/a/b/pull/0', 'https://github.com/a/b/pull/1; rm -rf /'])('refuses %s', (value) => expect(parsePrUrl(value)).toBeNull())
})

describe('checkGate with --pr: the pr-reviewer handoff', () => {
  it.each(PR_HANDOFF_FROM)('from %s: sets the PR and moves the card to In Review: Implementation', (status) => {
    expect(checkGate('pr-reviewer', ticket(status), { prUrl: PR })).toEqual({ ok: true, retry: false, startMove: { from: status, to: 'In Review: Implementation' }, setPr: PR })
  })

  it('in In Review: Implementation with no PR: sets it, no move; with the same PR: nothing to do', () => {
    expect({ unset: checkGate('pr-reviewer', ticket('In Review: Implementation'), { prUrl: `${PR}/files` }), same: checkGate('pr-reviewer', ticket('In Review: Implementation', PR), { prUrl: PR }) }).toEqual({
      unset: { ok: true, retry: false, startMove: null, setPr: PR },
      same: { ok: true, retry: false, startMove: null },
    })
  })

  it('still refuses a card before the implementation columns or after review, an invalid URL, and another skill', () => {
    const refusal = (result: ReturnType<typeof checkGate>) => (result.ok ? 'ok' : result.message)
    expect({
      early: refusal(checkGate('pr-reviewer', ticket('In Review: Spec'), { prUrl: PR })),
      late: refusal(checkGate('pr-reviewer', ticket('Released'), { prUrl: PR })),
      bad: refusal(checkGate('pr-reviewer', ticket('In Progress: Implementation'), { prUrl: 'owner/name#1' })),
      other: refusal(checkGate('planner', ticket('Ready: Spec'), { prUrl: PR })),
    }).toEqual({
      early: 'SCOOP-66 Route planner is "In Review: Spec"; pr-reviewer --pr moves a card to "In Review: Implementation" only from "Ready: Plan" or "In Progress: Implementation". No model call was made.',
      late: 'SCOOP-66 Route planner is "Released"; pr-reviewer --pr moves a card to "In Review: Implementation" only from "Ready: Plan" or "In Progress: Implementation". No model call was made.',
      bad: '--pr owner/name#1 is not a GitHub pull request URL (https://github.com/<owner>/<repo>/pull/<number>). No model call was made.',
      other: '--pr is for pr-reviewer only; planner takes no PR URL. No model call was made.',
    })
  })

  it('without --pr is exactly as before: the missing PR and the earlier Status are refused', () => {
    const missing = checkGate('pr-reviewer', ticket('In Review: Implementation'))
    const early = checkGate('pr-reviewer', ticket('In Progress: Implementation'))
    expect({ missing: missing.ok ? '' : missing.message.includes('its PR property is not set'), early: early.ok ? '' : early.message.includes('pr-reviewer needs "In Review: Implementation"') }).toEqual({ missing: true, early: true })
  })
})

describe('startFlow with --pr (the --cloud launcher)', () => {
  it('sets the PR, moves the card to In Review: Implementation, keeps Dev, and records both', async () => {
    const client = fakeBoard('In Progress: Implementation')
    const started = await startFlow({ skill: 'pr-reviewer', repo, argument: { kind: 'ticket', ref: 'SCOOP-66' }, board: BOARD, client, prUrl: PR })
    expect({
      calls: client.calls,
      ticket: { status: started.ticket.status, pr: started.ticket.pr, dev: started.ticket.dev },
      trace: started.trace.actions.map((entry) => `${entry.action} ${entry.detail}`),
      file: (await readTicketMd(started.folder))?.pr,
    }).toEqual({
      calls: ['resolve SCOOP-66', `set PR=${PR}`, 'move In Progress: Implementation -> In Review: Implementation'],
      ticket: { status: 'In Review: Implementation', pr: PR, dev: 'Someone' },
      trace: ['resolve SCOOP-66 resolved from SCOOP-66', `set PR = ${PR} (--pr)`, 'move In Progress: Implementation -> In Review: Implementation'],
      file: PR,
    })
  })

  it('without --pr refuses before any board write, as before', async () => {
    const client = fakeBoard('In Progress: Implementation')
    await expect(startFlow({ skill: 'pr-reviewer', repo, argument: { kind: 'ticket', ref: 'SCOOP-66' }, board: BOARD, client })).rejects.toThrow(FlowRefused)
    expect(client.calls).toEqual(['resolve SCOOP-66'])
  })
})

describe('the --local board stage with --pr', () => {
  /** The session: performs the listed actions on the fake board and writes ticket.md as each `then` says. */
  async function perform(client: Fake, actions: BoardAction[]) {
    for (const action of actions) {
      if (action.action === 'resolve') {
        const found = await client.resolveTicket(action.ticket)
        const dir = action.folder.includes('<') ? folder() : action.folder
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, TICKET_FILE), renderTicketMd({ ...found, pulledAt: new Date().toISOString() }))
      }
      if (action.action === 'set' || action.action === 'move') {
        if (action.action === 'set') await client.setProperty('page-66', action.name, action.value)
        else await client.moveTicket('page-66', action.from, action.to)
        const current = (await readTicketMd(folder()))!
        await writeFile(join(folder(), TICKET_FILE), renderTicketMd(action.action === 'move' ? { ...current, status: action.to } : { ...current, [action.name.toLowerCase()]: action.value }))
      }
    }
  }

  it('lists the PR set and the move (no Dev), then is ready on the In Review card with the PR, and records both', async () => {
    const client = fakeBoard('In Progress: Implementation')
    const options = { skill: 'pr-reviewer' as const, repo, argument: { kind: 'ticket' as const, ref: 'SCOOP-66' }, board: BOARD, stateDir: join(repo, '.work', '.local', 'pr-reviewer'), env: {}, prUrl: PR }
    const resolve = await localBoardStep(options)
    if (!('stage' in resolve)) throw new Error('expected the resolve stage')
    await perform(client, resolve.stage.actions)
    const claim = await localBoardStep(options)
    if (!('stage' in claim)) throw new Error('expected the claim stage')
    expect({ actions: claim.stage.actions.map((action) => (action.action === 'set' ? `set ${action.name}=${action.value}` : action.action === 'move' ? `move ${action.from} -> ${action.to}` : action.action)), expected: claim.stage.verify.status }).toEqual({
      actions: [`set PR=${PR}`, 'move In Progress: Implementation -> In Review: Implementation'],
      expected: 'In Review: Implementation',
    })
    await perform(client, claim.stage.actions)
    const ready = await localBoardStep(options)
    if (!('ready' in ready)) throw new Error('expected the ticket')
    expect({ status: ready.ready.ticket.status, pr: ready.ready.ticket.pr, board: client.props, trace: ready.ready.trace.actions.map((entry) => `${entry.action} ${entry.detail}`) }).toEqual({
      status: 'In Review: Implementation',
      pr: PR,
      board: { Dev: 'Someone', PR },
      trace: ['resolve SCOOP-66 resolved from SCOOP-66 by the session', `set PR = ${PR} (--pr) by the session`, 'move In Progress: Implementation -> In Review: Implementation by the session'],
    })
  })

  it('reaches beforeRun through DriverTicketArgs.prUrl, and refuses without it', async () => {
    const client = fakeBoard('In Progress: Implementation')
    await mkdir(folder(), { recursive: true })
    await writeFile(join(folder(), TICKET_FILE), renderTicketMd({ ...(await client.resolveTicket('SCOOP-66')), pulledAt: '2026-12-01T00:00:00.000Z' }))
    const ctx = { skill: 'pr-reviewer' as const, repo, env: {} }
    const first = await beforeRun(ctx, { positional: 'SCOOP-66', prUrl: PR })
    if (first.kind !== 'stage') throw new Error('expected the resolve stage')
    await perform(client, first.stage.actions)
    const claim = await beforeRun(ctx, { positional: 'SCOOP-66', prUrl: PR })
    expect(claim.kind === 'stage' ? claim.stage.actions.map((action) => action.action) : claim.kind).toEqual(['set', 'move'])
    const refused = await mkdtemp(join(tmpdir(), 'pr-handoff-none-'))
    await writeFile(join(refused, 'aspira.json'), JSON.stringify({ board: BOARD }))
    const plain = { skill: 'pr-reviewer' as const, repo: refused, env: {} }
    const resolve = await beforeRun(plain, { positional: 'SCOOP-66' })
    if (resolve.kind !== 'stage') throw new Error('expected the resolve stage')
    const dir = join(refused, '.work', 'scoop-66-route-planner')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, TICKET_FILE), renderTicketMd({ ...(await client.resolveTicket('SCOOP-66')), status: 'In Progress: Implementation', pr: undefined, pulledAt: new Date().toISOString() }))
    await expect(beforeRun(plain, { positional: 'SCOOP-66' })).rejects.toThrow('pr-reviewer needs "In Review: Implementation"')
    expect(await readFile(join(dir, TICKET_FILE), 'utf8')).toContain('In Progress: Implementation')
    await rm(refused, { recursive: true, force: true })
  })
})
