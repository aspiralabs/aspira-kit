// Which model each agent runs on, for the cost table and the run telemetry. Keep in step with the agent.ts files.
// Dependency-free so build-feature and the ticket scripts can import it under plain node type stripping.
export const MODELS: Readonly<Record<string, string>> = {
  'pr-reviewer': 'anthropic/claude-sonnet-5',
  ava: 'anthropic/claude-opus-5.5',
  cole: 'anthropic/claude-opus-5.5',
  nova: 'anthropic/claude-opus-5.5',
  reba: 'anthropic/claude-opus-5.5',
  dex: 'anthropic/claude-opus-5.5',
  iris: 'anthropic/claude-opus-5.5',
  quinn: 'openai/gpt-6-luna',
}

/**
 * The session model each kind of turn runs on in the default (in-session) mode (SCOOP-66). The routine specialist
 * seats hunt through one lens over a budgeted packet: the lighter, faster model. The lead turns, Quinn's rulings,
 * the two documents and the two checks, decide what the review says: the strong model. The cloud seats keep the
 * models of their agent.ts files (MODELS above). aspira.json `models` can move either: `pr-reviewer.seats` or
 * `pr-reviewer.lead`, and `pr-reviewer.<agent>` (one agent's every turn) wins over both.
 */
export const SESSION_ROUTING = { seats: 'sonnet', lead: 'opus' } as const

/** Which routing a stage's turns take: `seats` for the review rounds, `lead` for the verifier, documents and checks. */
export const routeOf = (stage: string): keyof typeof SESSION_ROUTING => (stage === 'seats' ? 'seats' : 'lead')
