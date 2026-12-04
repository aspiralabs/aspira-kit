import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { readEffectiveAspira } from '@aspiralabs/ai/common/lib/aspira-config'
import { agentVersion, recordAgentVersion } from '@aspiralabs/ai/common/lib/agent-version'
import { exitCodeFor } from '@aspiralabs/ai/common/lib/run-status'
import { TicketArgumentError, parsePrUrl } from '@aspiralabs/ai/common/lib/ticket'
import { parseSizeFlag } from '@aspiralabs/ai/common/lib/size-tier'
import { afterRun, attachArg, beforeRun, handleRunError, sessionUsageStep, verifyRun, UsageError, type DriverTicketArgs } from '@aspiralabs/ai/common/lib/ticket-driver'
import { FlowRefused, writeBoardTrace } from '@aspiralabs/ai/common/lib/ticket-flow'
import { runLocal } from '../agent/lib/local.ts'

// One step of a --local review. The ticket comes first: the `board` stage (resolve, pull) is printed
// before anything else, and the driver refuses, before any model stage, when ticket.md does not show
// In Review: Implementation with the PR set. Then the next stage's tasks (prompt and output file per
// task) or, once every stage is done, the exported review with the end-of-run board actions (the
// push of review.md as the PR Review page; the reviewer makes no move). --verify is the last step.
// --finish exports what exists as incomplete. The knowledge folder is now this run's own job: it
// fetches the pages itself through the shared walk when none were given, and a missing
// NOTION_TOKEN/KNOWLEDGE_PAGE or a --knowledge DIR that does not verify is reported blocked
// (exit 1), not the old refused/3. Every step names the agent package that ran (`agent`).
const usage = 'Usage: pnpm review:local --repo <absolute-repo> (--ticket [ID | URL] | --no-ticket <github-pr | absolute-repo-path>) [--branch B] [--base main] [--max-rounds N] [--output DIR] [--knowledge DIR] [--since DIR] [--max-cost USD] [--no-comment] [--force-pull] [--verify] [--finish] [--parent-run RUN:NONCE] [--attach JSON] [--pr URL] [--size xs|s|m|l] [--full-review]'
const REFUSED = 3
const SKILL = 'pr-reviewer' as const

/** The session usage report of a --local hand run: <export>/trace/session-usage.json (KIT-19, F9). */
const sessionUsageFile = (exportDir: string) => join(exportDir, 'trace', 'session-usage.json')

const agent = await agentVersion(new URL('..', import.meta.url))
let context = { skill: SKILL, repo: '' }
let ticketArgs: DriverTicketArgs = {}
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      ticket: { type: 'string' },
      'no-ticket': { type: 'string' },
      branch: { type: 'string' },
      base: { type: 'string' },
      'max-rounds': { type: 'string' },
      output: { type: 'string' },
      knowledge: { type: 'string' },
      since: { type: 'string' },
      'max-cost': { type: 'string' },
      'no-comment': { type: 'boolean' },
      'force-pull': { type: 'boolean' },
      verify: { type: 'boolean' },
      finish: { type: 'boolean' },
      'parent-run': { type: 'string' },
      attach: { type: 'string' },
      pr: { type: 'string' },
      size: { type: 'string' },
      'full-review': { type: 'boolean' },
    },
  })
  if (values.repo === undefined || positionals.length > 0 || (values.ticket !== undefined && values['no-ticket'] !== undefined)) throw new UsageError(usage)
  context = { skill: SKILL, repo: values.repo }
  const rounds = values['max-rounds']
  // SCOOP-66: --pr <url> hands over a PR the card does not name yet (build-feature stopped before opening it, or it
  // was opened by hand): validated here, set on the card and the card moved to In Review: Implementation by the board stage.
  let prUrl: string | undefined
  if (values.pr !== undefined) {
    if (values['no-ticket'] !== undefined) throw new FlowRefused('--pr links a PR to the ticket; with --no-ticket pass the PR itself as the source')
    const parsed = parsePrUrl(values.pr)
    if (parsed === null) throw new FlowRefused(`--pr ${values.pr} is not a GitHub pull request URL (https://github.com/<owner>/<repo>/pull/<number>)`)
    prUrl = parsed
  }
  let size: ReturnType<typeof parseSizeFlag>
  try {
    size = parseSizeFlag(values.size)
  } catch (error) {
    throw new FlowRefused(error instanceof Error ? error.message : String(error))
  }
  ticketArgs = { positional: values['no-ticket'] ?? values.ticket, noTicket: values['no-ticket'] !== undefined, forcePull: values['force-pull'], parentRun: values['parent-run'], ...(prUrl === undefined ? {} : { prUrl }) }
  const outputFor = (folder: string) => values.output ?? join(folder, 'pr-review')
  if (values.verify === true) {
    const verified = await verifyRun(context, { positional: values.ticket, attach: attachArg(values.attach) }, outputFor)
    console.log(JSON.stringify({ pending: false, stage: 'board-verify', ...verified, agent }, null, 2))
    if (!verified.verified) process.exitCode = 1
  } else {
    const before = await beforeRun(context, ticketArgs)
    if (before.kind === 'stage') {
      console.log(JSON.stringify({ ...before.stage, agent }, null, 2))
    } else {
      // With a ticket the source is its PR property; the gate already refused when it was unset. With pullRequest false
      // there is no PR: the ticket's worktree branch is reviewed against the repos entry's base as a local source, and the ticket stays so PR Review is still pushed.
      const noPr = before.kind === 'ticket' && !readEffectiveAspira(values.repo).config.pullRequest
      const source = before.kind === 'none' ? before.path : noPr ? values.repo : (before.ticket.pr || prUrl)
      if (source === undefined || source === '') throw new FlowRefused(`${before.kind === 'ticket' ? before.ticket.id : 'the ticket'} has no PR property set; the implementor sets it when it opens the PR`)
      const local = before.kind === 'none' || noPr
      const outputDir = before.kind === 'ticket' ? outputFor(before.folder) : values.output
      const result = await runLocal({
        source,
        sessionRepo: values.repo,
        ...(before.kind === 'ticket' ? { ticketDir: before.folder } : {}),
        ...(local && values.branch !== undefined ? { branch: values.branch } : {}),
        ...(local && values.base !== undefined ? { base: values.base } : {}),
        ...(rounds === undefined ? {} : { maxRounds: Number(rounds) }),
        ...(outputDir === undefined ? {} : { output: outputDir }),
        ...(values.knowledge === undefined ? {} : { knowledge: values.knowledge }),
        ...(values.since === undefined ? {} : { since: values.since }),
        ...(values['max-cost'] === undefined ? {} : { maxCost: Number(values['max-cost']) }),
        noComment: values['no-comment'] === true,
        finish: values.finish === true,
        ...(size === undefined ? {} : { size }),
        ...(values['full-review'] === true ? { fullReview: true } : {}),
      })
      if (!result.pending) await recordAgentVersion(result.dir, agent)
      if (!result.pending && before.kind === 'ticket') {
        const board = await afterRun(context, before, { status: result.status, reasonCode: result.reasonCode, exportDir: result.dir, verifyCommand: `pr-reviewer.sh local ${before.ticket.id} --verify`, sessionUsage: sessionUsageFile(result.dir) })
        console.log(JSON.stringify({ ...result, agent, ...board }, null, 2))
      } else {
        if (!result.pending) await writeBoardTrace(result.dir, before.trace)
        const report = before.kind === 'ticket' && result.pending ? await sessionUsageStep(SKILL, before.folder, sessionUsageFile(outputFor(before.folder))) : {}
        console.log(JSON.stringify({ ...result, agent, ticket: before.kind === 'none' ? 'none' : `${before.ticket.id} ${before.ticket.title}`, ...(before.kind === 'none' ? {} : { folder: before.folder }), ...report }, null, 2))
      }
      if (!result.pending) process.exitCode = exitCodeFor(result.status)
    }
  }
} catch (error) {
  if (error instanceof FlowRefused || error instanceof TicketArgumentError) {
    console.log(JSON.stringify({ pending: false, status: 'refused', stage: 'board', reason: error.message, agent }, null, 2))
    console.error(`pr-reviewer local: refused: ${error.message}`)
    process.exitCode = REFUSED
  } else {
    const result = await handleRunError(context, error, ticketArgs)
    console.log(JSON.stringify({ pending: false, status: result.status, reason: result.reason, agent }, null, 2))
    console.error(`pr-reviewer local: ${result.status}: ${result.reason}`)
    process.exitCode = result.exitCode
  }
}
