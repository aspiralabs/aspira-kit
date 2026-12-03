// Rules that earned their place in the skill, each pinned by the sentence that
// carries it. A rewrite that drops the sentence reads as a harmless tidy-up;
// this test makes it a failure with the reason attached. Rewording is fine:
// update the phrase and keep the reason.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const skill = 'skill/aspira-spec-writer/SKILL.md'
const instructions = 'agent/instructions.md'

const rules = [
  { reason: 'the agent is the single source of truth; the skill only runs it', file: skill, phrase: 'This skill only runs the official spec-writer agent' },
  { reason: 'the routing and reporting rules live in the agent and are read at runtime, never restated here', file: skill, phrase: 'read the file named in `orchestrator` in full' },
  { reason: 'the idea is source data; embellishing it hides choices the review should surface', file: skill, phrase: 'Never rewrite or embellish the idea' },
  { reason: 'local mode is only faithful if each phase gets the exact agent prompt', file: skill, phrase: 'do not edit the prompt files' },
  { reason: 'the specialists (and, on S, the lens beside the critic) are independent seats; run one after another they cost their sum in wall clock', file: skill, phrase: 'Launch every task of a stage in one message' },
  { reason: 'a subagent told anything beyond the file names drifts from the agent prompt; the stage prints the exact message, one Read and the Write tool (NOM-79 round 2)', file: skill, phrase: 'with `agentPrompt` as the message and nothing else' },
  { reason: 'a schema rejection gets one resend, not a loop', file: skill, phrase: 'send that error back once' },
  { reason: 'the Notion engineering rules are mandatory for every Aspira agent, local mode included', file: skill, phrase: 'The engineering guidelines are mandatory' },
  { reason: 'local mode loads the guidelines itself with load-knowledge, from the pages the agent is configured with; the session never fetches them (F49)', file: skill, phrase: '`local` runs `load-knowledge` itself, once per run' },
  { reason: 'a truncated or missing guideline page would write and review against rules the phases never saw', file: skill, phrase: 'A truncated or missing guideline page stops the run, naming it' },
  { reason: 'local mode runs on one vendor and one session; it must be labelled as not independent', file: skill, phrase: 'its review is not independent of the writer' },
  { reason: 'a failed rerun must not be papered over with the previous report', file: skill, phrase: 'do not present an earlier report as the new result' },
  { reason: 'the idea file is never edited in place', file: skill, phrase: 'The idea file is never modified' },
  { reason: 'the ticket is the argument; a path is the exception and must be asked for', file: skill, phrase: 'A file path only works with `--no-ticket`' },
  { reason: 'the gate runs before any model call, so a wrong Status costs nothing', file: skill, phrase: 'refused before any model call' },
  { reason: 'the skill owns its moves; a session that moves cards on its own drifts from the board', file: skill, phrase: 'Never move a card anywhere the stage does not list' },
  { reason: 'a human owns every Ready column (BOARD-004)', file: skill, phrase: 'It never moves a card to a Ready column' },
  { reason: 'a push failure is reported with the local path and the success move is still made', file: skill, phrase: 'say so with the local path of the spec and still make the move' },
  { reason: 'the report starts with the run status (F4), then the ticket, the moves, the pages pushed and the working folder', file: skill, phrase: 'Start the report with the run status and the ticket ID and title' },
  { reason: 'a non-zero exit is the run status to relay, never a crash to retry (F5)', file: skill, phrase: 'A non-zero exit is a run status to relay' },
  { reason: 'only a load-knowledge snapshot stands in for the guidelines; a copied or edited file is refused (F50)', file: skill, phrase: '`--guidelines` takes only a `REQUIRED.md` that `load-knowledge` wrote' },
  { reason: 'the launcher owns the board work around a cloud run; the agent must not make a third move', file: instructions, phrase: 'do not move the card yourself' },
  // The report rules of specs/agents-human-lists.md F5 live in the agent, where every mode reads them.
  { reason: 'a human reads the worst finding first; an unsorted list buries it', file: instructions, phrase: 'present the findings in severity order (critical, high, medium, low, info)' },
  { reason: 'the plain-English line is what a product owner reads; the evidence is there when asked', file: instructions, phrase: 'each with its plain-English line first and its evidence available on request' },
  { reason: 'an open decision without a recommendation sends the human back to the trace', file: instructions, phrase: 'present every open decision with its recommended answer' },
  { reason: 'a summary that drops an item hides it; the header count must equal the list', file: instructions, phrase: 'never summarise away an item' },
  { reason: 'a ticked answer in the decisions file is the author\'s decision on the next run', file: instructions, phrase: 'is read on the next run of the writer in the same output directory and recorded as the author\'s decision' },
]

it('pins each rule with a distinctive phrase', () => {
  const phrases = rules.map((r) => r.phrase)
  expect(new Set(phrases).size).toBe(phrases.length)
  for (const phrase of phrases) expect(phrase.length).toBeGreaterThanOrEqual(20)
})

for (const { reason, file, phrase } of rules) {
  it(`${file} keeps: ${reason}`, () => {
    expect(readFileSync(join(root, file), 'utf8')).toContain(phrase)
  })
}

// The skill only runs the agent. Its rules live in agent/instructions.md and must not be
// restated in SKILL.md, or the two drift the first time the agent changes.
const agentRules = [
  'Do not write or review the spec yourself',
  'never write a spec without it',
  'Do not retry incomplete results automatically',
  'An incomplete run is not a spec to plan from',
  'A ready spec is still a proposal for the author to accept',
]
const restatements = ['write the spec yourself', 'not a spec to plan from', 'retry a failed or incomplete', 'proposal for the author', 'notion.com/p/', 'in severity order', 'plain-english line', 'evidence available on request', 'recommended answer', 'summarise away']

it('the agent rules this file checks for are still in agent/instructions.md', () => {
  const text = readFileSync(join(root, instructions), 'utf8')
  for (const rule of agentRules) expect(text).toContain(rule)
})

it(`${skill} points at agent/instructions.md and restates none of the agent's rules`, () => {
  const text = readFileSync(join(root, skill), 'utf8')
  expect(text).toContain('agent/instructions.md')
  for (const rule of [...agentRules, ...restatements]) expect(text.toLowerCase()).not.toContain(rule.toLowerCase())
})
