# Spec-to-plan

Converts a reviewed business spec into a concrete implementation plan. Research reads the current repository, engineering guidelines and configured read-only MCP sources. The planner turns that evidence into ordered file changes, wiring instructions, unit/integration test cases and verification commands. It never implements code or executes planned commands.

## Run

Use Node 24+ and install workspace dependencies with `pnpm install`.

```bash
pnpm -C /absolute/ASPIRA_KIT/packages/ai/planner plan \
  /absolute/feature/spec.reviewed/spec.reviewed.md \
  /absolute/repository /absolute/REQUIRED.md
```

An optional fourth argument selects an output directory. The default is `plan.review/` beside the input spec. For the standard `spec.reviewed/spec.reviewed.md` artifact, `plan.review/` is a sibling of `spec.reviewed/`, keeping the spec report's top level clean.

The eve entry point accepts the same inputs:

```bash
pnpm -C /absolute/ASPIRA_KIT/packages/ai/planner exec eve invoke \
  "Plan implementation of /absolute/feature/spec.reviewed/spec.reviewed.md against /absolute/repository; required guidelines snapshot: /absolute/REQUIRED.md"
```

Without a snapshot, the eve router uses `load-knowledge` and its `requiredHostFile`. That loader needs the existing Notion integration credentials and Docker sandbox. The direct CLI with a snapshot needs neither Docker nor an eve server. Both use the shared environment and optional `.env.development.local`.

## Calling skill

Use `/aspira-planner /absolute/path/to/spec.reviewed.md`. Add `--guidelines /absolute/REQUIRED.md` for the direct CLI; otherwise the skill uses the Notion-loading eve entry point. `--repo` and `--output` are optional.

By default (`planner.sh local <spec>`, or `pnpm run plan:local <spec> <repo>`; `--cloud` launches the agent instead), the same pipeline runs inside a Claude Code session and makes no model call itself. It first prints a `knowledge` stage listing the Notion pages this agent's knowledge configuration loads (`KNOWLEDGE_PAGE`, `KNOWLEDGE_REQUIRED`, then the topic pages the required pages route to), and refuses to start without them or a `--guidelines` snapshot. Then it prints the research and planning tasks, each prompt assembled at that moment from `agent/instructions.md` and `agent/lib/prompts.ts`, validates each output against `agent/lib/plan.ts`'s schemas (one resend on failure, `--finish` to export as incomplete) and exports the same `plan.review/` through the runner's own assessment code, with the rules used in `trace/knowledge.json`.

The skill source is `skill/aspira-planner/`. `kit` writes it to `~/.claude/skills/aspira-planner/` from the global package, never into the project. Its launcher supports `start`, `status`, bounded `wait`/`watch`, and `local` commands.

## Context and models

Configure `MCP_READ_CONNECTIONS` from `.env.example` for read-only Notion/Aspira UI access. Use `pnpm mcp:check` to probe the connections. UI plans require actual successful catalog and component-document reads. Secrets stay in environment variables. A Codex connector is not automatically inherited by this runtime.

Research defaults to Opus 5.5 with ten tool steps. Planning defaults to GPT-6.1 Sol. Override with `SPEC_PLAN_RESEARCH_MODEL` and `SPEC_PLAN_MODEL`. Research, planning and preparation have no elapsed-time limit; manual cancellation remains available. There are no automatic retries.

## Output

```text
plan.review/
  plan.reviewed.md
  run-analysis.md
  trace/
```

The plan contains exact create/modify/delete targets, named symbols, technical instructions, dependencies, source evidence and completion outcomes. Separate unit and integration checklists specify setup, action and assertions. Every business criterion maps to implementation and tests; implementation depends on prior test-writing tasks. Final verification follows implementation.

`run-analysis.md` shows reported cost, tokens and wall time per agent/model turn, plus measured totals. Parallel durations are not summed as wall time. Eve routing and prior guideline loading are excluded; absent cost metadata remains unreported.

`trace/` holds the original spec, guidelines, research, structured plan, checks, model prompts/outputs, tool activity, usage and source commit/dirty state. Reruns preserve the previous report under `trace/history/`. The source spec is unchanged.

`ready` means structural/evidence checks passed, not that tests ran or a human approved the plan. Product decisions yield `needs-author`; missing evidence, invalid tasks, failed calls or missing UI documentation yield `incomplete`. A returned draft prominently shows that status. When no structured plan is produced, only analysis and trace are exported. The CLI exits by run status: exit 0 is ready, 1 incomplete or blocked, 3 refused, 5 needs-author (its own code, so a script can tell a run waiting on the author from a failure). Revalidate repository context before building; source quotes and structural checks do not prove semantic correctness.

## Verification

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm exec eve info
```

Tests use synthetic specs and fake model calls. They establish orchestration, validation and output behavior, not live model quality or speed. This package is published with the kit; a change to it needs a changeset.

## Size tiers (NOM-79)

The planner reuses the size tier the spec writer recorded in `spec.reviewed/trace/review.json`. On XS, with the spec writer's exploration there, it skips explore and research and runs one `planning-lite` phase whose flat files and tests list code turns into a three-task plan (tests, implementation, verification): one test per Feature and a verification command, no correction pass, no guideline coverage ask. S gets one correction pass; M and L are unchanged. `--size xs|s|m|l` and `--full-review` override it, as for the spec writer.

At every tier the context is budgeted: the source packet inlines only the touched files and their tests, in line windows around the cited lines, within 60KB (the rest by name); each phase gets the text of only the rules it checks, with REQUIRED.md named; guideline topic pages and the run packet's repository map are named, not inlined; a correction pass gets the plan, its failed checks and research's touch list, not the research again. On S the spec writer's exploration replaces the planner's explorers.

On S (NOM-79 round 2), with the spec writer's exploration, one `research-plan` subagent (opus) researches and plans over one copy of the evidence and answers `{ research, plan }`, which the driver splits; the correction pass runs only when that plan fails its checks. XS and S checks may group every rule that does not apply to the touched paths into one `{"rule": "n/a: REV-002, ...", "evidence": "..."}` check; on M and L such a group counts for no rule. In `--local`, the source packet is sized by tier (XS 6KB, S 9KB, M and L 24KB), XS/S get each rule's first line with REQUIRED.md named, and the repository instructions the session already loads are named, not inlined.
