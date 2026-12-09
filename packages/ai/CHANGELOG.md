# @aspiralabs/kit

## 0.22.2

## 0.22.1

## 0.22.0

### Minor Changes

- 02e0157: Implementor speed fixes from SCOOP-66. That M build took 45 minutes and 684k tokens, with only 5 minutes in subagents. About 20 minutes went to re-running the Docker-backed integration suite inside waves, and the full unit suite ran five times at the end. Each orchestrator stage prompt was about 44 KB.

  - **Verification budget.** Every plan task command is now classified as targeted or suite-wide (`implementor/agent/lib/verify-budget.ts`).
    - Targeted: names test files, paths or test names, a scoped typecheck or lint, or a non-check command.
    - Suite-wide: the whole unit suite, an integration or e2e suite, a full build, or a repo-wide check, lint or typecheck.
    - A wave re-runs only targeted commands, each once, plus the typecheck and lint of the packages it touched.
    - A suite-wide command is deferred to the final verification and runs once there, deduplicated across tasks. Where it is safe, the wave runs the same runner restricted to the task's own test files.
    - A task whose tests have no other run keeps the suite command in its wave, so tests-first red and green is never skipped. Worker briefs list what to run and what not to run.
  - **Run once, read the log.** The final verification lists each check with a log file. The procedure says:
    - Run each suite in the foreground with a timeout, never a background sleep loop.
    - Read results from the saved log, and re-run a suite only after changing code.
    - Record every check under `## Verification record` in `implementation.md`. The driver refuses a log that does not name every check.
  - **Dedupe with the build-feature project gate.** In a build-feature step (`--parent-run`), a final check identical to a project gate check (same normalized command, same directory) is recorded as `deferred to project gate`. The gate still runs it and stops the build if it fails.
    - A check aspira.json marks `ciOnly` is never run locally.
    - A `baselineDiff` check's failures that the base shares are surfaced as pre-existing, using the gate's cached baseline when there is one, and are not investigated.
    - Standalone runs run everything else.
    - The gate resolution moved to `common/src/lib/project-gate.ts` so the implementor and build-feature read the same gate. `build-feature/src/gate.ts` re-exports it.
  - **Compact orchestrator prompts.** Each stage carries, verbatim:
    - the procedure's intro and the sections the stage works under;
    - the always-on sections: Run to completion, the task discipline, Building it right and Never;
    - the local part of `instructions.md`, with the cloud steps and the duplicated research section dropped.
      Sections left out are named, with the file. After parallelize, a stage gets its lanes' rule text, not REQUIRED.md in full again.
  - **Single-lane chains are one stage.** A worker wave and the waves right after it that have no worker lane are one `wave-commit` stage (`waves` in the stage). The stage input:
    - pastes the tasks the orchestrator builds, so it does not re-read plan.json;
    - pre-fills each wave's `git add` paths, commit message and output record.
      The verification stage pre-fills the feature table from the plan.
  - **`implementor/scripts/implementor-dryrun.ts`** prints the before/after cost of a SCOOP-66-shaped build and an S build with no model call: prompt bytes per stage, round trips and suite-wide runs. "Before" is the previous commit's own code, run from git.

- 0bd7a27: Speed and hang fixes from SCOOP-66 (a 91-minute M build whose PR review cost $30.34, more than the build itself):

  - **pr-reviewer seats scale with the size tier.** The tier is `--size` when given, else the one the ticket's spec writer or planner recorded, else computed from the diff with the kit's deterministic tier rules. XS runs 2 seats, S 2, M 4 (not 6), L all 6, and `--full-review` all 6. Nova always sits. Within the cap, the seats the diff needs come first: security for API/auth/secret/schema/migration/env paths, design system for UI files, then testing, performance and DX (`agent/lib/seats.ts`). Every stage prints `seats`, and `findings.md`'s Run notes name them.
  - **Lighter model routing in the default mode.** Routine seats run on `sonnet`; Quinn, the documents and the checks stay on `opus`. aspira.json `models` can move them with `pr-reviewer.seats`, `pr-reviewer.lead` or `pr-reviewer.<agent>`.
  - **One shared, budgeted review packet.** The packet every seat starts from now also carries the rule lines of the guideline pages beyond the required reading (a 12,000-character digest). Seats are told not to re-read those pages.
  - **`/aspira-pr-reviewer <ticket> --pr <url>`.** Use it when build-feature stopped before opening the PR, or the PR was opened by hand. It validates the GitHub PR URL, sets the card's PR property, and moves the card to `In Review: Implementation` from `Ready: Plan` or `In Progress: Implementation`. It then writes the PR Review page and the PR comment instead of refusing. Without `--pr`, behaviour is unchanged. `--size` and `--full-review` are accepted too.
  - **No more hung wait loops.** `build-feature.sh wait-step <output>` is the one wait for a step or fix report. It returns on `step-*.json` or on the `.json.accepted` name the driver renames it to. It exits 124 after `--timeout` (default 3600s), and it reaps its child on exit, INT, TERM and HUP. Step and fix stages print it as `wait.command`, and SKILL.md no longer tells the session to write its own `until … sleep` loop.
  - **The project gate tells CI-only, missing infrastructure and pre-existing failures from real ones** (extends KIT-97):
    - aspira.json `gates` entries take `ciOnly: true`: the check is recorded as not run, CI-only.
    - They also take `baselineDiff: true`: a failing check is compared with the same command on the merge-base, cached per base sha. Failures the base shares are recorded as pre-existing in the Build Summary.
    - Output showing only missing local infrastructure (ECONNREFUSED on localhost, no Docker CLI or daemon, testcontainers without a runtime) is recorded as not run, with the reason.
    - A new failing test, a mixed infrastructure-plus-code failure, or a failure with no test names to compare still stops the run.

### Patch Changes

- c7f993d: Fixes for six bugs reported against kit 0.21.0 (NOM-11, NOM-44):

  - **KIT-94: the groomer no longer rejects its own `### Follow-ups` heading.** `validateIdeaSummary` and the driver's `summaryHeadingProblem` now read one allowed-heading list (`IDEA_SUMMARY_HEADINGS`: `### Decisions`, `### Follow-ups`, `### Terms`). An `--autonomous` or take-recommended groom that records a may-go-on follow-up writes `groom.json` and ends ready.
  - **KIT-95: a spec with no UI no longer ends incomplete on missing UI catalog evidence.** When the run only inferred UI from the idea's or spec's words and the touched paths (explore's touches, the draft's blast radius) name no UI file, the UI-evidence check is recorded as not applicable (`UI evidence: not applicable …` in `trace/checks.md`, `ui` in the report): no ui seat, no `list_components` requirement, no incomplete status. A spec that touches a UI file still needs the catalog read.
  - **KIT-96: the planner replaces an empty Plan placeholder.** A pulled Plan page that is only the board's "No plan yet. …" placeholder (or empty) and has no review record no longer makes the export refuse `plan.review/`; the placeholder is kept under `trace/history` and the planner reaches a ready plan. A Plan page with real content and no review record is still protected.
  - **KIT-97: the project gate has a `not run` status.** A gate command that cannot run in this environment (a missing optional dependency, a tool not installed) is recorded with `notRun` and its reason, distinct from pass and fail. When the rest of the gate is green the run goes on, and the Build Summary and the end of the run name the checks to repeat in a complete checkout. A real failure, or a `notRun` without the environment's evidence in its output, still stops the run; so does a gate where nothing could run.
  - **KIT-98: decision option matching is tolerant.** `recommended` (and a ticked or chat answer) may name an option by its text with case, quotes, punctuation and spacing aside, by number or letter (`2`, `option 2`, `B`), or by a paraphrase that clearly picks exactly one option. The record keeps the option's exact text. Ambiguous or unrelated text is still refused. Rebuilding a decision record with equivalent wording keeps the prior answer, so settled questions are not asked again.
  - **KIT-93: late Agent usage has a home.** Every step and fix stage prints `agentUsage` (a side file `.local/build-feature/usage/<nonce>.json` and the `build-feature.sh usage` command that writes it). The orchestrating session records each Agent notification there without holding the run, and a final notification replaces an interim one. The driver merges the side files into that run's steps at the summary and telemetry stages, so a report read before its usage arrived still ends with it. Usage stays with its run: a figure equal to an earlier run's same step, or longer than the step ran, is left out. A step total equal to the sum of its subagents is flagged double-counted, and the telemetry counts the subagents once. Step and fix prompts tell subagents to copy each `<usage>` block verbatim and leave missing values null, never estimates. This covers the implementor, code-analyzer and fix steps too.

## 0.21.0

### Minor Changes

- a7dfe23: Size tiers and an XS fast track for the spec writer and the planner (NOM-79: a "My Recipes" nav entry spent 1.06M tokens in the spec step and 716k in a planner that still failed):

  - A deterministic size tier (`xs`, `s`, `m`, `l`, no model call) read from what the spec writer's explore phase says the change touches. Anything touching an API route, auth, a schema, a migration or env/config is at least `m`, and `--size` can never take it below. When explore lists its touches, the risk floor comes from the touched paths and from an optional `risks` list explore sets for a risk no touched path shows yet (a new route file); the idea's own words count only without that touch list (no touches, the draft's `## Blast radius` fallback, review mode), and a negated mention ("no new endpoint", "without an API") is ignored. The tier's reason line names which source decided. An exploration with no touch list runs the full path, as before.
  - `--size xs|s|m|l` and `--full-review` on `/aspira-spec-writer`, `/aspira-planner` and `/aspira-build-feature` (default mode only). The tier is recorded in `trace/review.json` and `run-analysis.md`, kept in the build-feature run state, shown in the Build Summary and sent as the `aspira.size_tier` telemetry attribute. No Notion property changes.
  - Review seats by tier: XS runs one `critic` (Sonnet in `--local`) that reviews and reconciles in one phase; S a lens and the critic; M research, four lenses picked by risk and reconciliation; L the full six. Rules no seat runs are recorded as `n/a by tier` checks rows instead of failing `Uncovered guideline`.
  - A compact packet for every review phase: the groomed decisions, explore `file:line` facts, only the paths under the touched areas and only the guideline text of the rules that phase is assigned, instead of the full guidelines and a 4,000-path map per phase. The draft no longer reloads the run packet's path map.
  - XS and S specs keep at most 5 and 8 Features; extra Features, and Features that trace to nothing the groomed idea asked for, move under `## Skipped / Follow-ups` instead of failing.
  - Decisions carry an optional `addsScope`. Under `--take-recommended` or `--autonomous`, a decision whose recommended option adds scope is recorded as a follow-up (spec writer, spec reviewer, groomer), never taken on the author's behalf.
  - XS planner: reuses the spec writer's exploration instead of exploring and researching again, runs one `planning-lite` phase, and builds a valid three-task plan by code; one test per Feature and a verification command, no correction passes and no guideline coverage ask. S gets one correction pass; M and L are unchanged.
  - Budgeted context at every tier (NOM-79 benchmark: planner research prompts of ~340KB inlining twenty whole files, most unrelated to the change). The planner's source packet inlines only the files the spec's blast radius and the spec writer's touches name, plus their direct tests, in ±40-line windows around the cited lines and within 60KB; everything else the selection reaches is listed by name. Each planner phase gets the text of only the rules it checks (REQUIRED.md named for the rest), guideline topic pages by name instead of in full, and the run packet without its repository map; a correction pass gets the plan, its failed checks and research's touch list, not the research and source again. On a NOM-79-shaped fixture: explore 272→23KB, research 274→59KB, planning 230→22KB, repair 227→12KB.
  - On S, as on XS, the planner reuses the spec writer's exploration instead of running its own explorers (research still runs), including in `--no-ticket` runs whose spec sits beside `spec.reviewed/`.
  - The spec writer's source packet uses the same budget; an exploration that lists no touches is sized from the draft's `## Blast radius` before falling back to the full path.
  - Implementor (`--local`): a worker whose lane names rules gets those rules' text in its brief instead of reading every knowledge page in full, and a wave-commit stage gets its lanes' rules instead of REQUIRED.md in full again. Its gates are unchanged.
  - Round 2 (NOM-79 profile: 3.47M tokens on an S change, mostly every subagent turn re-reading a 26k-token base plus a 15k-37k-token phase prompt; four prompts over Claude Code's 25k-token Read cap):
    - `--local` prompts no longer inline the repository's root CLAUDE.md and the files it `@imports` (AGENTS.md) when the session works in the repository, since Claude Code already loads them into every subagent; they are named in one line. The launchers export the session's directory as `ASPIRA_SESSION_CWD`. When it is not known to be loaded, XS/S keep only the AGENTS.md gotchas that mention a touched path, a path segment or a glossary term. The implementor's worker brief no longer lists those files to read again. Cloud runs are unchanged.
    - `--local` prompts also leave out the guidelines' provenance header, glossary entries the idea and spec never use, and the groomed decisions a spec already carries verbatim (the draft is pointed at the idea's list, the critic's idea and the compact packet name it). XS/S review packets list the touched files and their siblings instead of every path under the touched apps, and the planner's local source packet is sized by tier (XS 6KB in ±10-line windows, S 9KB in ±12, M and L 24KB in ±30; cloud keeps 60KB). Output schemas are one line of JSON. On a NOM-79-shaped S fixture, in estimated tokens: explore 18.0k→10.5k, draft 20.0k→10.9k, ui 25.4k→11.3k, critic 29.8k→11.8k, planner research 31.4k plus planning 21.2k → one research-plan 19.4k.
    - Every `--local` task prints `agentPrompt`, the exact message to launch its subagent with: Read the prompt in one Read call (not cat), write the output with the Write tool (never a Bash heredoc, which cut off a 10.9k-token research.json mid-stream and cost 326s). A prompt still over the cap is written as continuation files, each one Read.
    - S planner: one `research-plan` subagent (opus) researches and plans over one copy of the evidence and answers `{ research, plan }`, split by the driver; the correction pass runs only when that plan fails its checks. When the spec writer's touches include a UI file, XS/S prompts state the list_components read as required and record it, so a plan ends `ready` with the MCP available.
    - XS/S rule checks may be compact: one short line per rule that applies, and every rule that does not apply to the touched paths in one `n/a: REV-002, REV-003, ...` check. On M and L such a group covers no rule, so each still needs its own reasoned check.
    - S spec review: the specialist and the critic run side by side in one `critic` stage. The specialist reconciles its own findings, code merges the two reconciliations (the specialist's edit ids prefixed with its name), and only when they do not merge is the critic asked once to reconcile every finding.
    - S planner tests: the `research-plan` prompt states the validator's rule next to its test rules (S, M and L need at least one `unit` and one `integration` case, only XS is exempt; the integration case may pin an unchanged contract a changed surface relies on). A correction pass for `Missing unit/integration tests` is told every link a new case needs (the writing tests task's testIds and featureIds, the implementation tasks' dependency on it, the verification task's testIds), and the merge adds a patched case to the testIds of the one tests task that writes its file when no tests task lists it. Before this, a repair that added the integration cases was discarded because it left that link out.

## 0.20.3

### Patch Changes

- 09d9160: The knowledge walk follows inline page links again. Notion's markdown endpoint (Notion-Version 2026-03-11) now renders them as `<mention-page url="…">Title</mention-page>`, and the walk matched only the self-closing `<mention-page url="…"/>`, so it loaded the index alone and every step that needs Review Verification stopped with "Required knowledge page not loaded". Both forms are read, and a paired mention keeps its title.

## 0.20.2

### Patch Changes

- dd652a5: Fixes for the bugs the ScoopLine SCOOP-4 run hit on 0.20.1:

  - Spec review and planner ask once more for only the rule rows still missing before counting a rule uncovered (KIT-81).
  - Groomer normalizes fact quotes with backticks or line breaks, and a Grooming Decisions pull equal to the old copy no longer loops the board stage (KIT-82).
  - build-feature `--approve <spec-writer|planner> --reason "<why>"` records an author approval of a stopped step's output and continues the run (KIT-83).
  - The planner plans from a spec the author approved, not only from a clean review banner (KIT-84).
  - Exports keep the session's `trace/session-usage.json` instead of refusing it or moving it to history (KIT-85).
  - `--verify` reports the run status the export computed (KIT-86).
  - The planner reruns from In Review: Plan after the author answers a decision; build-feature moves to Ready: Plan only on a ready plan (KIT-87).
  - A step that stops the run reads the card again, so the Build Summary shows its real Status (KIT-88).
  - The planner's research and planning prompts carry the author's ticked decisions (KIT-89), matched by decision id rather than question text (KIT-90).
  - The board stage gates on the board's Status, not a stale `ticket.md` (KIT-91), and does not pull pages whose content has not changed (KIT-92).

## 0.20.1

### Patch Changes

- b0ed3d5: build-feature and worktree fixes from the NOMNOMZZ NOM-43 run:

  - **The test step reads AGENTS.md correctly (KIT-77).** With no `gates` in aspira.json, it now takes the per-change sentence ("Shipping to dev needs …") when AGENTS.md has one. It skips commands marked release-only or prod-only, and commands meant for another app.
  - **The fix stage's allowed files are wider (KIT-73).** A fix may now edit test files the branch already changed, such as an integration suite. Citations with line suffixes (`a.ts:42`, `a.ts:10-20`, `a.ts:27,31`) now match their file.
  - **A step's pull no longer refuses files the run itself pulled (KIT-72).** Every pull records a hash of each file it wrote (`.pulled.json`). A file that still holds exactly the last pull is overwritten without `--force-pull`. The code analyzer never fixes or formats `.work/`, `.worktrees/` or `.codebase-map/`.
  - **A step report with null times keeps its usage (KIT-80).** Null fields count as not reported instead of throwing the whole usage away. Step skills under `--parent-run` still record the subagents they launch.
  - **The Build Summary stops listing unchanged answers as deviations (KIT-79).** A groomer answer whose tick carries a plain "(recommended)" note is no longer reported as "changed from X to X".
  - **Worktrees and `kit init` keep aspira.json (KIT-78).** A run started inside a worktree links the main checkout's aspira.json before reading it. `kit init` in a worktree with no aspira.json links the main checkout's file and updates it instead of writing a bare one. The "no Aspira project here" message names `kit init`.
  - **A fresh worktree runs `prisma generate` (KIT-75).** It runs after the install in an app with a Prisma schema and a prisma dependency.
  - **Launchers find the global kit without PATH (KIT-76).** When `kit` is not on PATH, the launchers look in `$PNPM_HOME`, `~/Library/pnpm` and `~/.local/share/pnpm`, then ask pnpm. If they still can't find it, the error says how to fix PATH.

## 0.20.0

### Minor Changes

- 2215366: Client harness: aspira.json keys (repos, workRoot, statusFlow, pullRequest, guidelines, extend) let a client project run the agents (KIT-68)
- 3c40a5e: The in-session spec writer, planner and pr-reviewer use the codebase map when aspira.json sets `useCodebaseMap: true` (off by default), and the pr-reviewer flags a changed file outside the spec's Blast radius as a low finding (KIT-70)

## 0.19.0

### Minor Changes

- b31d5bc: A codebase map the agents can query for blast radius. `kit map-codebase` builds a per-repo map of files, packages and import edges (TypeScript compiler resolution against each repo's own tsconfig, so `@/` aliases and workspace packages resolve as internal edges), `--check` reports freshness, `brief <target>` prints a bounded packet (read-first paths, impact paths, focused tests, accepted notes, stale warnings), and `notes` runs a step driver whose subagents propose candidate notes that a person accepts or retires. The map lives in `.codebase-map/` in the repo, or under the folder named by the new optional `codebaseMaps` key of the nearest `aspira.json` for a client harness; `kit update` adds `.codebase-map/map/` to the global git ignore. New `/aspira-map-codebase` skill (thirteen skills now), a `kit doctor` information line for the map, and `brief` importable from `@aspiralabs/ai/codebase-map`. `typescript` moves from devDependencies to dependencies. Adapted from cartographer (Apache-2.0); see `THIRD_PARTY_NOTICES`.
- ded5382: The Aspira skills, hooks and process pointers now live on the engineer's machine, not in each product repo. `kit update` installs the latest global kit and writes the twelve `/aspira-*` skills and three hooks to `~/.claude`; every `kit` command refreshes them when they are behind the running kit. `kit init` stops writing the harness and removes what earlier kits committed (skills, hooks, hook entries, the `AGENTS.md` managed block and the kit's `.gitignore` lines), then prints the commit to make. `kit doctor` checks the global harness and fails while committed leftovers remain. Launchers find the project from the working directory and run only the global kit.

### Patch Changes

- 5ba647a: Codebase map: @aspiralabs/codebase-map and kit map-codebase (KIT-69)
- ef351ed: Global harness: /aspira-\* skills, hooks and process live only in the engineer's ~/.claude, never in a project repo (KIT-71)

  aspira.json is git-ignored in every repo, never committed: the global ignore lists it, `kit init` stops tracking a committed one (the file stays) and restores one a pull deleted, ticket worktrees link the main checkout's, and `kit doctor` fails while git tracks it (KIT-71)

  `kit upgrade` and the /aspira-upgrade skill move an existing project to the global harness: update the global kit, remove the committed harness, stop tracking aspira.json, and commit on a yes; no stack wiring is touched (KIT-71)

- 9f90243: A `Telemetry not written: the telemetry file could not be written` notice now names the error that stopped the write (for example `EACCES` or `EEXIST`), whatever the cause, instead of only a folder it cannot write.

## 0.18.0

### Minor Changes

- 885bf72: Ticket worktrees are isolated: each gets its own database branch, dev server and webhooks, set up by `kit worktree` (rerun it to resume a failed step) and torn down after the merge or by `kit cleanup`. New `kit dev` starts the worktree's dev server, which visual verify uses, and `kit db migrate --name <n>` runs migrations against the worktree's own database.

### Patch Changes

- 16ae13b: The planner accepts a spec criterion that keeps behaviour unchanged when a tests task writes a test pinning it, with no implementation task; before, such a criterion could never pass ("No implementation maps to F14", NOM-43). In a default (not `--autonomous`, not `--cloud`) build-feature run, the groomer step runs in the build-feature session instead of a subagent, so its exit-criterion questions and Confirm reach the human; before, a subagent could not ask them and the run always stopped incomplete at grooming.

## 0.17.1

### Patch Changes

- c4f8d56: The global `kit` no longer hands commands to a project's own copy from an earlier kit, so `kit init` in a project that still has one removes it instead of running the old version. `kit init` with no `--app` works on the app `aspira.json` records.

## 0.17.0

### Minor Changes

- f5d87a3: `@aspiralabs/ai` is installed globally only (`pnpm add -g @aspiralabs/ai`), never as a project dependency. `kit init` no longer adds it, and removes one an earlier kit added; `kit doctor` fails while a project declares it. The `/aspira-*` launchers run the agents from the global install (found with the new `kit package-dir`), blocked with "run kit init" when a skill's `.kit-version` differs from it. The hooks are copied into `.claude/hooks/aspira/` and `.claude/settings.json` runs them from there, so nothing points into `node_modules/@aspiralabs/ai`. To move a project: `pnpm add -g @aspiralabs/ai@latest`, then `kit init` in the project, and commit `package.json`, the lockfile and `.claude/`.
- 61a8aa3: Explorers run on Haiku, and a spec review phase that breaks a checked rule gets one send-back instead of ending the run.

  - The spec writer's and the planner's explore phases default to `haiku` in session runs (`spec-writer.explore`, `planner.explore`; aspira.json `models` still overrides them) and to `anthropic/claude-haiku-4.5` in the cloud (`SPEC_WRITER_EXPLORE_MODEL`, `SPEC_PLAN_EXPLORE_MODEL`). Review specialists stay on Sonnet; draft, research, planning and reconciliation on Opus.
  - A review lens whose checks rows leave out one of its assigned rules, or research leaving out a rule no lens owns, is sent back once with the missing rules named, before the coverage check counts "Uncovered guideline". A reconciliation whose bookkeeping fails (a duplicate or rejected finding carrying edits, an edit no finding cites, unknown or duplicate gap resolutions, a candidate that breaks the spec contract) is sent back once with those problems. A second miss is the run problem it was before. In a session run the send-back is its own task (`outputs/<phase>.sent-back.json`), so the refused output stays on disk. On SCOOP-7 each of these ended a finished review incomplete and cost a full rerun (about 1.3M tokens).

### Patch Changes

- 96eabdb: Five fixes from the ScoopLine SCOOP-7 and SCOOP-8 runs.

  - Planner: the final-verification rule names what to change. A task after the verification gets "The last task must be the verification task: P19 (handoff) comes after P18. Move it before P18 (taskOrder) and drop any dependency on P18"; a missing dependency names the implementation tasks to add. The planning prompt says handoffs come before the verification. Both repair passes had kept a trailing handoff, since the old message gave them nothing to change.
  - Implementor: a `local` call after a ready export, with HEAD where the build left it, answers from that export. It used to start a new run whose gate read the build's own commits as plan drift and rewrote the trace as refused.
  - build-feature: the skill launches each step subagent with a background wait on its report file and steps the driver as soon as the report exists, never holding the run for the Agent tool's usage numbers (the driver already takes a report without them). Runs sat idle for hours waiting on a hand-back or on telemetry.
  - Page pushes through the Notion API put nested children inside the block's type object (`bulleted_list_item.children`, `table.children`), send one level of children per request, and always send a table with its rows; a block holding a table sends its children in a later request. Nested lists three deep and tables, at the top or inside a list, no longer fail with Notion's 400.
  - Spec writer: a write-mode retry (from In Progress: Spec) keeps every answer the author ticked in the previous run's decisions file. The draft prompt states them as settled, and any the draft leaves out is written into its `## Decisions` before the review, which then treats it as settled. A retry had kept 1 of 3.

## 0.16.0

### Minor Changes

- 2b6e14f: Aspira Labs now publishes three packages: `@aspiralabs/ui`, `@aspiralabs/config` and `@aspiralabs/ai`. `@aspiralabs/ai` holds everything AI-related in one package: the eleven `/aspira-*` skills, the agents behind them (groomer, spec-writer, planner, implementor, code-analyzer, pr-reviewer, build-feature, visual-verify) and the `kit` command. It replaces the former `@aspiralabs/kit`, `@aspiralabs/agents` and the per-agent packages, which stop receiving releases (their history stays in this changelog).

  Install it globally per engineer (`pnpm add -g @aspiralabs/ai`) and as a devDependency of each project; inside a project the project's copy runs, and `kit init` copies the skills pinned to that version. `kit` and the session-start hook now check once a day whether a newer version exists and print the upgrade commands, staying silent when offline. The engineer setup guide and the 0.15 to 0.16 migration guide in Notion describe the steps.

- 7d002ee: The planner stops re-reading what research already read.

  - A plan change may cite its evidence as `path#symbol`: the checker finds the symbol in the file, so planning no longer opens files only to copy a line number.
  - Research lists every file the change touches (`touches`: operation, symbols, line window, why), and planning writes its changes from that list.
  - Planning and repair get the source packet's index (paths and line counts) instead of the whole packet, and are told research is settled evidence.
  - When the spec's source spans two or more areas of the repository, explorers read the areas in parallel before research (`stage: "explore"` in the session, parallel calls in the cloud), and research builds on their findings. `planner.explore` in aspira.json `models` sets their model and effort.

- 86c3404: Planner speed and model experiments.

  - `aspira.json` `models` takes a reasoning effort as well as a model (`{ "model", "effort" }`), and `<step>.<phase>` keys set the tasks inside a step (`planner.planning`, `spec-writer.explore`, `implementor.worker`, …). Unset keys keep the defaults.
  - Plans can `move` a file or a whole directory in one change; the planner's checker and the implementor's target check follow the move, so later tasks name files at their new paths.
  - A planner correction pass returns only the tasks and tests it changes, merged into the plan, instead of rewriting the whole plan.
  - Planning keeps each change's instructions and each test to its intent, so the plan is shorter to write and to read.

### Patch Changes

- c1fa8df: In-session runs push their pages (Plan, Spec, Implementation, PR Review…) through the Notion API with the markdown converter when NOTION_TOKEN is set, instead of having the session retype each page through the Notion MCP. A failed API push falls back to the session push action.
- 6b3d376: The in-session groomer takes a Confirm ticked on Grooming Decisions as the Confirm when the round leaves nothing to ask, instead of asking it again in chat. A build-feature run resumed after the human ticked Confirm on the page no longer stops a second time for the same Confirm.

  The run marker ("Run: … in progress") on a pulled Grooming Decisions page is never carried into the Notes of the next rendering, so a verbatim page replace no longer puts it back after the unmark action removed it.

- 63fd5e5: Condense Packages (KIT-65)
- d81d1ba: The in-session PR reviewer reviews a pull request whose diff GitHub refuses through the API (406, too large): the diff is rebuilt from the PR's paged file list instead of ending the review incomplete. A PR at GitHub's 3,000-file listing limit is refused with a message to split it, never reviewed in part.

  build-feature reads the files a review finding cites from a `Location:` line written without a list bullet, the way the PR reviewer writes it, so a fix of that finding is no longer refused as editing files outside the findings.

## 0.15.0

### Minor Changes

- cb7af85: /aspira-build-feature now fixes every review finding at medium or above, not just critical and high. It runs the project gate again on each fix before the next review, and stops after four reviews. A fix that would contradict a ticket decision is not made; the run asks the human and hands the answer to the next fix. Once the last review leaves nothing medium or above, the run merges the PR itself (a new `merge` stage: wait for the PR checks, `gh pr merge --merge`, read back MERGED) and moves the card to Ready: Implementation on its run-start approval (BOARD-004 revised). The Playbook's Step 9 and Step 10 text says the same. When aspira.json names `releases`, the run updates the feature's entry on the open release page between the merge and the move: the row's state, the checklist, the open lows as follow-ups, and the summary checked against the merged diff.

  Three gaps from the NOM-38 run are fixed as well:

  - Gate cwd: a gate command the repository's AGENTS.md names now runs in aspira.json `app` when it runs a package.json script only the app has (it ran at the root and failed on "Command check not found").
  - KNOWLEDGE_PAGE: aspira.json takes a `knowledge` field (the Agent Instructions page URL). The run builds the engineering guidelines from it when the environment has no KNOWLEDGE_PAGE, and passes them to every step, so step subagents no longer depend on the session's shell environment. `kit doctor` checks it like the other Notion URLs.
  - Code analyzer: a card that reaches In Review: Implementation without a clean analyzer run on its last build gets the gate and the analyzer there first, and the analyzer's fixes are committed and pushed to the open PR.

### Patch Changes

- @aspiralabs/agent-common@0.15.0

## 0.14.0

### Patch Changes

- @aspiralabs/agent-common@0.14.0

## 0.13.0

### Minor Changes

- e6199cd: KIT-58: visual-verify opens a UI-touching build in a real browser before the gate and reports what it saw. It is a new skill-only package, `/aspira-visual-verify`, that build-feature runs as a phase and that runs on its own (report only) on a ticket In Progress or In Review: Implementation. Projects add an `aspira.json` `dev` entry (`{cwd, command, url, backendDeployed}`) to turn it on.

### Patch Changes

- Updated dependencies [e6199cd]
  - @aspiralabs/agent-common@0.13.0

## 0.12.0

### Minor Changes

- 87ad569: KIT-54: research can happen at any stage. One research rule, verbatim in every in-session task prompt and every cloud agent's instructions: anything missing or vague is looked up first, in the repository's code, in Notion (any page or database the rules, the ticket, the idea or the spec point to) and in public documentation; what a phase was given is a head start, not a wall; "unknown" or a gap only once that research is exhausted, naming where it looked. The cloud research, reconciliation, draft and planning phases now read through tools (they were tool-less structured calls), with `notion_read` and `notion_search` on the integration token for any Notion page or database. The planner no longer fails on research or plan gaps: they are notes for the approver, listed as `openGaps`. The guidelines snapshot's INDEX.md lists the databases the rules link (Approved Technologies, ADRs) and how to read their rows.

### Patch Changes

- Updated dependencies [87ad569]
  - @aspiralabs/agent-common@0.12.0

## 0.11.1

### Patch Changes

- @aspiralabs/agent-common@0.11.1

## 0.11.0

### Minor Changes

- da30ab0: KIT-52: every PR description and the feature's section on the release page carry a plain-English "what it fixed" summary that becomes the release notes. The implementor writes `## What it fixed` at the top of `implementation.md` (headline with the ticket and the apps touched; one numbered item per problem fixed with Before and Now in user-visible terms; supporting changes; still to do; loose ends) and the local driver refuses a log without it. The shared PR body renderer puts that section first, verbatim (secrets redacted, markdown kept), with a visible placeholder when the log has none; the cloud implementor's pull request body starts with it. build-feature's release-row stage carries it as `whatItFixed` and has the session add `### <ID> — what it fixed` under the Features table of the open release page. `kit playbook` Steps 10 and 11 name it.

### Patch Changes

- Updated dependencies [da30ab0]
  - @aspiralabs/agent-common@0.11.0

## 0.10.0

### Minor Changes

- 23c44cf: KIT-51: running in the session is the default mode of every `/aspira-*` skill, and `--cloud` is the flag for the separate agent. `/aspira-<skill> <ID>` now does what `<ID> --local` did; `--local` is still accepted and means the default. `/aspira-build-feature <ID>` runs every step in the session and `--cloud` runs every step's cloud agent (`--autonomous` is refused with `--cloud`). The Playbook rows, `kit playbook`, the progress notes' Next action and the build-feature resume command print the commands without `--local`; a cloud run's commands carry `--cloud`. The launchers accept `--cloud` and `--local` and refuse the one that contradicts the subcommand.

### Patch Changes

- Updated dependencies [23c44cf]
  - @aspiralabs/agent-common@0.10.0

## 0.9.2

### Patch Changes

- Updated dependencies [de787ea]
  - @aspiralabs/agent-common@0.9.2

## 0.9.1

### Patch Changes

- Updated dependencies [1fcdff8]
  - @aspiralabs/agent-common@0.9.1

## 0.9.0

### Minor Changes

- 3412b52: KIT-48: cut build-feature working time. SIFT-11 spent 10.8 hours working, 5.7 of them in subagents; this release removes the waste the run telemetry showed.

  - **Code analyzer on a ticket fixes only the branch's changed files.** Auto-fix and the model fix run on the files the ticket branch changed against `origin/main` (or `main`), with per-file commands (`eslint --fix <files>`, `prettier --write <files>`, ruff, black, gofmt, rubocop); diagnostics in untouched files are reported as pre-existing in `report.md` and `diagnostics.json`, never fixed and never a reason to end incomplete. `--no-ticket` keeps the whole tree.
  - **One spec step.** `/aspira-spec-writer` is the one spec skill: from Ready: Idea it explores, drafts and runs the one specialist review on the draft; from In Review: Spec it reviews the answered spec again (`spec.reviewed/spec.reviewed.md`, or `spec.md`) with no move. Its output is `spec.reviewed/` in the reviewer's layout plus `spec.md`; it pushes Spec, Spec Reviewed and, for needs-author, Spec Review Decisions. The Playbook row for In Review: Spec runs the spec writer. `@aspiralabs/spec-reviewer` is a library only: its skill, eve agent and local driver are gone, and `kit init` removes the old `aspira-spec-reviewer` skill folder.
  - **Parallel exploration.** An idea that names two or more repository areas gets one explorer per area, launched in one message, and the explorations merge; the draft, research and reconciliation prompts are held to the packet (no re-exploration, at most five confirming reads).
  - **One pre-built packet per run.** build-feature writes `.work/<id>-<slug>/packet.md` before each step (the repository map, aspira.json facts, the ticket's files, the guidelines folder) and passes `--packet` to the spec writer and the planner, which put it in front of every phase's context.
  - **Guidelines built once per ticket.** build-feature walks Notion into `.work/<id>-<slug>/knowledge/` on the first step and, before every later step, compares the pages by hash: unchanged, the step gets the folder (`--guidelines <dir>/REQUIRED.md`, or `--knowledge <dir>`); any page changed, the whole folder is rebuilt. Without a token or `KNOWLEDGE_PAGE` every step loads its own, as before.
  - **One consolidated grooming round.** Round 1 asks every question the idea needs across every branch and closes the rest; the driver refuses a round 1 that leaves a branch neither asked nor closed. A second round happens only when an answer invalidates other questions.
  - **Model routing per task.** Every task a `local` stage prints names its `model` (opus, sonnet or haiku); the orchestrating session launches each task's subagent on it. Research and reconciliation on opus, explorers and specialists on sonnet, the analyzer's fixes on haiku; the pr-reviewer's seats follow its own model map. Fable stays the orchestrator.

### Patch Changes

- Updated dependencies [3412b52]
  - @aspiralabs/agent-common@0.9.0

## 0.8.15

### Patch Changes

- @aspiralabs/agent-common@0.8.15

## 0.8.14

### Patch Changes

- @aspiralabs/agent-common@0.8.14

## 0.8.13

### Patch Changes

- @aspiralabs/agent-common@0.8.13

## 0.8.12

### Patch Changes

- @aspiralabs/agent-common@0.8.12

## 0.8.11

### Patch Changes

- Updated dependencies [db3dd67]
  - @aspiralabs/agent-common@0.8.11

## 0.8.10

### Patch Changes

- @aspiralabs/agent-common@0.8.10

## 0.8.9

### Patch Changes

- @aspiralabs/agent-common@0.8.9

## 0.8.8

### Patch Changes

- @aspiralabs/agent-common@0.8.8

## 0.8.7

### Patch Changes

- @aspiralabs/agent-common@0.8.7

## 0.8.6

### Patch Changes

- 0f7a1dd: The slowest build-feature test files are split by describe block so CI shards finish together, and two kit tests (`kit worktree` T49, `kit cleanup` T31) no longer depend on running as a non-root user. The reusable `kit-checks` workflow takes a `runs-on` input for the runner label (default `ubuntu-latest`).
  - @aspiralabs/agent-common@0.8.6

## 0.8.5

### Patch Changes

- 4818573: Tests no longer depend on each other. build-feature's tests run concurrently within a file (each builds its own fixture, and temp folders are removed once per file), and the kit's install test does its one `kit init` in setup instead of in its first test. The reusable `kit-checks` workflow now runs build, lint, typecheck and each test shard as separate parallel jobs; a product keeps today's behaviour by default and can pass `prepare` and `test-shards` to narrow the pre-build and shard its tests.
  - @aspiralabs/agent-common@0.8.5

## 0.8.4

### Patch Changes

- Updated dependencies [048c839]
  - @aspiralabs/agent-common@0.8.4

## 0.8.3

### Patch Changes

- Updated dependencies [e9e31fa]
  - @aspiralabs/agent-common@0.8.3

## 0.8.2

### Patch Changes

- Updated dependencies [bcb410e]
  - @aspiralabs/agent-common@0.8.2

## 0.8.1

### Patch Changes

- Updated dependencies [45d3cdb]
  - @aspiralabs/agent-common@0.8.1

## 0.8.0

### Patch Changes

- @aspiralabs/agent-common@0.8.0

## 0.7.4

### Patch Changes

- Updated dependencies [d219f21]
  - @aspiralabs/agent-common@0.7.4

## 0.7.3

### Patch Changes

- Updated dependencies [a09d6de]
  - @aspiralabs/agent-common@0.7.3

## 0.7.2

### Patch Changes

- Updated dependencies [d51d79c]
  - @aspiralabs/agent-common@0.7.2

## 0.7.1

### Patch Changes

- @aspiralabs/agent-common@0.7.1

## 0.7.0

### Minor Changes

- 9212f60: `/aspira-groomer <ID>` grooms a Backlog card before it reaches Ready: Idea: it moves the card Idea → Grooming, interviews the author in rounds on the ticket's Grooming Decisions page, grounded in the repository, and on Confirm writes the settled Decisions and Terms into the Idea and moves the card to Shortlist; moving it on to Ready: Idea stays the human's step. `kit init` installs the seventh skill, `@aspiralabs/agents` brings in `@aspiralabs/groomer`, and `kit next` sends Idea and Grooming cards to the groomer. The spec writer, spec reviewer, planner and implementor treat a groomed spec's `## Decisions` section as settled and do not reopen it.

  Also in `@aspiralabs/agent-common`: the Idea a ticket pull reads now ends at the next heading of its own level or shallower, so `###` subsections under `## Idea` (the groomer's Decisions and Terms) reach every skill's `idea.md`; a ticket page Notion truncates is refused instead of read partially.

- f99dcc2: New `/aspira-build-feature` skill: a skill-only package, `@aspiralabs/build-feature`, that steps a deterministic driver through the whole AI-DLC process for a Feature Board ticket — idea to a reviewed, merge-ready PR — running each stage as a subagent of a `--local` Claude Code session instead of launching an agent. `kit init` installs it with the other `/aspira-*` skills via `@aspiralabs/agents`.

  `groomer`, `spec-writer`, `spec-reviewer` and `planner` take a shared `--take-recommended` option that answers non-exit-criteria questions with the recommended choice instead of asking, so build-feature's steps can run unattended; the decision records which answers were agent-taken so a rerun or a human override can tell. `@aspiralabs/kit` now exports a `playbook` entry point (`@aspiralabs/kit/playbook`) that build-feature's driver imports to route each ticket Status.

  `/aspira-build-feature` runs in two modes: with `--local` every step skill runs with `--local` in the session; without it every step runs its skill's default cloud-agent mode and the run waits on it (the mode is in the run state and the Build Summary). Each run works the ticket in its own git worktree, `.worktrees/<TYPE>-<ID>` on `<feat|fix|chore>/<id>-<slug>` from the card's Type, and pushes with `git push -u origin HEAD` from there. `@aspiralabs/agent-common`'s `resolve-ticket` script now also prints the card's `type`.

  The project gate runs every command with credentials (Notion, GitHub, npm, AI Gateway tokens and any `*_TOKEN`, `*_SECRET`, `*_KEY` or `*_PASSWORD` variable) removed from its environment. In cloud mode, gate scripts in `package.json` that differ from `origin/main` are shown to the human as a diff and run only on their "run" answer.

- f8eb4f6: `kit cleanup` deletes the `.work/` folders and `.worktrees/<TYPE>-<ID>` ticket worktrees whose card is Released or Dropped, after listing them with the card's live Status and asking (`--yes` skips the question, `--only` limits it to the confirmed paths); it never removes a worktree with uncommitted or unpushed work and deletes only the local branch, with `git branch -d`. `kit worktree <ticket>` creates or reuses the ticket's worktree on its `feat/`, `fix/` or `chore/` branch from `origin/main`, links `.env.local`, and installs and builds. When it reuses a branch it did not make here under the card's name (for example one that exists only on origin), it prints the branch's last commit and skips install and build, so nobody's scripts run before you have read them; `--install` runs them. `kit init` installs three kit-owned skills, `/aspira-cleanup`, `/aspira-next` and `/aspira-worktree`, which `kit doctor` checks against the `@aspiralabs/kit` version, and writes `.worktrees/` and (unless already ignored) `.env.local` into `.gitignore`; `kit doctor` fails without them. The Playbook's Step 1 mentions `kit worktree` and Step 12 ends with `kit cleanup`.

  `kit next` now finds `@aspiralabs/agent-common` by its package name, so it works in the self-hosting kit checkout, and prints the cause on stderr whenever the board does not answer instead of a bare "see the error above". `@aspiralabs/agent-common`'s `resolve-ticket.ts` also prints the card's `type=` and working-folder `folder=`, and `error=unknown` or `error=unreachable` on failure. `@aspiralabs/kit` now depends on `zod`.

- 267beb0: Every skill now ends its run in one of five statuses — `ready`, `needs-author`, `incomplete`, `refused` or `blocked` — instead of each skill's own word (`complete`, `clean`, `confirmed`, `stopped`, `partial`, `nothing-detected`, `failed`). A launcher exits by the status: 0 for `ready`, 1 for `incomplete` or `blocked`, 3 for `refused` and 5 for `needs-author` (its own code, so a script can tell a run waiting on the author from a failure); every non-ready status carries the status word and a reason in its JSON. `readRunStatus` (`@aspiralabs/agent-common/lib/run-status`) still reads every old per-skill word, mapped onto its new status and reason code, so a record written before this change keeps resolving.

  Every `--local` driver writes `.work/<id>-<slug>/progress.md` after each stage: the ticket, its outputs, what finished, decisions taken, open issues and the one Next action to run, so a fresh session or a human can see where a ticket stands without re-reading the whole run folder. Every agent's `--local` knowledge stage now loads the engineering guidelines folder itself, once per run, through the shared load-knowledge walk, instead of asking the session to fetch it over the Notion MCP; `--guidelines` (and code-analyzer's and pr-reviewer's `--knowledge DIR`) accepts only a verified load-knowledge snapshot. After a ready implementor or code-analyzer run the note names Step 7 (the next changed app to analyze) or, once every app is analyzed for the ticket, Step 8 as exact commands on the branch the implementor recorded, with the PR body written to `.work/<id>-<slug>/pr-body.md`. Step 8 never stages a `.env*` file at any depth; one left out is named in the note's Open issues. `kit next` recognises Step 8's `git add`/`git commit`, `git push` and `gh pr create` lines through `progress-note-shapes.json`, now shipped in `@aspiralabs/agent-common`.

  The Playbook's Status table moved into `@aspiralabs/agent-common` (`lib/playbook.json`): `@aspiralabs/kit` reads it from there and now depends on `@aspiralabs/agent-common`, never the other way round. `@aspiralabs/kit/playbook` keeps exporting `PLAYBOOK`, `nextStep` and `commandFor`.

  build-feature's PR bodies (and the --local Step 8 note) gained a shared Summary/Evidence/Merge Danger renderer (`@aspiralabs/agent-common/lib/pr-body`): a file tree of the branch's changed files, every implementation task's red/green evidence grouped by feature ID (tailed and redacted), and a one-way/two-way door call for a native dependency or a migration path. build-feature itself now routes on the five statuses, runs each step through its own launcher script instead of the Playbook slash command, and reports its own run status (`buildRunStatus`, one of the five words, never its internal `stopped`/`finished` run-state bookkeeping words): its `end` stage carries the stop reason and status, and it exits by that status (a Dropped or nothing-to-do card now exits 3, refused). While it runs it keeps `.local/build-feature/active.json`, so a step's progress note resumes build-feature, and it writes its own `progress.md` when it stops.

  Every `/aspira-*` launcher skill (and `/aspira-build-feature`) is now `disable-model-invocation: true`: invoke it with its slash command or its launcher script directly, never by asking the model to decide to call it.

  **Breaking for projects.** Rerun `kit init` after upgrading, to pick up the updated skill files. A non-`ready` run now exits non-zero where it used to exit 0 for some old words (`confirmed`, `complete`, `clean`): a CI step or script that only checked for a crash, not the status word, will now see those stops as failures. Every `--local` run now needs `NOTION_TOKEN` in the environment, the app's `.env.local` or the project root's `.env.local` (never the agent package's own env file); without it the run reports `blocked` instead of printing a session fetch stage. A `--guidelines` file that is not a load-knowledge snapshot (for example a copied `trace/guidelines.md`) is refused.

### Patch Changes

- 2809ee1: Every skill writes a progress note and reports its real run status (KIT-2)
- Updated dependencies [9212f60]
- Updated dependencies [f99dcc2]
- Updated dependencies [f8eb4f6]
- Updated dependencies [49ccda8]
- Updated dependencies [2809ee1]
- Updated dependencies [267beb0]
- Updated dependencies [1b303a9]
  - @aspiralabs/agent-common@0.7.0

## 0.6.1

### Patch Changes

- 718c0d5: `kit init --app` works in a workspace whose root has its own package.json (pnpm-workspace.yaml or a "workspaces" field): it uses the root's `.npmrc`, lockfile, allowBuilds and prettier config instead of writing copies into the app, and moves any @aspiralabs packages the root declares to the same version as the app's. `kit doctor` flags a root kit package on another version. Repositories with no root package.json work exactly as before. The kit now reads JSON with comments and trailing commas, so a commented tsconfig.json no longer stops init or doctor.

## 0.6.0

### Minor Changes

- 8f782ff: `kit init --stack next` takes `--app <dir>` for a repository whose app is not the root: the Next app with its `package.json` and `node_modules` lives in `apps/web`, there is no root `package.json`, and Claude Code runs at the repository root. Run at the root with `--app apps/web`, the package steps (`.npmrc`, the install, `eslint.config.mjs`, `prettier.config.mjs`, `tsconfig.json`, `globals.css`) go into the app and the Claude-facing files go to the root: the `AGENTS.md` managed block, `CLAUDE.md`, `.mcp.json`, `.claude/settings.json`, `.claude/skills/aspira-*`, `.gitignore` and `aspira.json`, which records `"app": "apps/web"`. The paths inside those files point into the app: the hooks run as `sh apps/web/node_modules/@aspiralabs/kit/hooks/<name>.sh` and the MCP server as `node apps/web/node_modules/@aspiralabs/ui/bin/mcp.js`. Without `--app` nothing changes.

  `kit doctor --app` checks the app for the package-level items and the root for the Claude-facing items in one run; `kit doctor` and `kit next` read `app` from `aspira.json`, so they need no flag after `init`, and run from inside the app they find the root that wired it. `kit next` resolves the installed agents under the app's `node_modules`. The six skill launchers read `app` from the nearest `aspira.json` above them before walking up from the working directory, so they find the agents under `apps/web/node_modules` when run from the root; a project with no `app` resolves as before, and the `<AGENT>_AGENT_DIR` override still comes first. The audit-log hook writes its log at the project root (`CLAUDE_PROJECT_DIR`) rather than relative to wherever it is invoked.

  `kit init` now also adds `.aspira/` to the root `.gitignore` next to `.work/`, and `kit doctor` checks for it: the audit-log hook writes `.aspira/audit.jsonl` at the root on the first tool call, which otherwise dirties the tree of a freshly wired project. The kit's hook groups and its `aspiralabs-ui` MCP entry are replaced on a re-run of `init` rather than merged, so an entry from an earlier layout does not linger beside the current one.

## 0.5.5

### Patch Changes

- 37d738d: `kit next` finds the agents' TypeScript loader the way Node would, from an installed agent's real location, so it works in a pnpm project (the loader sits two levels up from a scoped package, not beside agent-common). When the board cannot be resolved it now prints the resolver's actual error instead of a guess.

## 0.5.4

### Patch Changes

- a406d37: The board module accepts the Feature Board's database page URL, the one a person copies from Notion and `kit init --board` stores, by looking up the database's data source on first use. Before, only the data source id worked, so `kit next` and every ticket-aware skill answered "the board did not answer" on a freshly initialised project.

## 0.5.3

### Patch Changes

- d267b93: `kit init` approves pnpm build scripts the way pnpm 12.4 expects: `allowBuilds: <name>: true` in `pnpm-workspace.yaml`, replacing the placeholder pnpm writes there, and it retries each install until no new build script is reported (at most five times).

## 0.5.2

### Patch Changes

- 45a0b17: `kit init` approves pnpm build scripts in `pnpm-workspace.yaml` (`onlyBuiltDependencies`), the place pnpm 12 reads, instead of the `pnpm` field of package.json, which pnpm 12 ignores.

## 0.5.1

### Patch Changes

- 109514a: `kit init` installs every `@aspiralabs` package at the kit's own version instead of a bare name, so the four packages stay in lockstep and pnpm 12's minimum-release-age policy cannot resolve a just-released version down to an older one (a fresh 0.5.0 install pulled `@aspiralabs/ui` 0.4.1). When pnpm 12 refuses a dependency's build script, `kit init` approves exactly the packages pnpm named in the project's `pnpm.onlyBuiltDependencies` and reruns the install, instead of failing.

## 0.5.0

### Minor Changes

- 375e69c: The agents are installed packages, not a source checkout. The seven agent packages publish with the kit at one version, and a new `@aspiralabs/agents` brings all of them into a project as one devDependency. `kit init` adds it and writes `.claude/skills/aspira-<agent>/` for each agent as a copy of the installed package's skill with a `.kit-version`; `kit doctor` prints the installed `@aspiralabs/agents` version and fails when a skill folder is missing or from another version. The `~/.claude/skills` symlinks are retired; the kit README says how to remove them.

  Every launcher resolves its agent as `<AGENT>_AGENT_DIR` (kit development only), then the package installed under the project, then its own location, and no longer reads `$ASPIRA_KIT`; one that lands on a checkout says it is running kit source. The agents run from `node_modules` with Node and amaro, reading the project's `.env.local` first, and every run reports and records the agent package version it ran. `kit init` also ships the `.claude/settings.json` hooks template again, which had been committed empty.

- c6e7dcf: `@aspiralabs/config` is eslint, tsconfig and prettier only. Its `agent/` folder is gone: the rules live in Notion (Engineering Central), the `AGENTS.md`, `CLAUDE.md`, `.mcp.json` and settings templates now ship in `@aspiralabs/kit` (`templates/agent/`), and the session hooks in `@aspiralabs/kit/hooks/`. The `./agent/*` export is removed.

  The managed block that `kit init` writes into a project's `AGENTS.md`, and the session-start hook, are pointers only: Agent Instructions for the rules, From Idea to Release and its Playbook for the process and "what is the next step", the Slop Repo and the kit gap pages for lessons. They restate no rule. `kit init` drops settings entries that still point at the retired config hook path.

  Feature work has one layout in every project: a gitignored `.work/<id>-<slug>/` per ticket, pulled from the Notion ticket and never committed. `kit init` adds `.work/` to `.gitignore` instead of creating `specs/`; `kit doctor` checks the ignore line and fails on a committed `specs/`, `docs/plans` or `docs/working-feature` folder.

- 808d84f: The Feature Board ticket is the argument of every skill. `/aspira-spec-writer`, `spec-reviewer`, `planner`, `implementor`, `code-analyzer` and `pr-reviewer` take a ticket ID such as `NOM-4`, a Notion page URL, or nothing when `.work/` holds one ticket; a file path needs `--no-ticket`. Before any model call a skill checks the ticket's Status against its row of the gate table and refuses, naming the Status it needs and who makes that move, when the Status is another. It pulls the ticket's pages into `.work/<id>-<slug>/` (`ticket.md`, `idea.md`, `spec.md`, `spec.reviewed/spec.reviewed.md`, `plan.review/plan.reviewed.md`, `plan.review/implementation.md`), leaving an unchanged file alone and refusing to overwrite a local file newer than its page without `--force-pull`. The spec writer, planner and implementor claim the card (Dev set, their In Progress status) on start and move it to their In Review status on success, the implementor only once it opened the PR; the reviewers and the analyzer make no move; nothing moves a card to a Ready column. On success each skill pushes its output back to the ticket under a fixed title (Spec, Spec Reviewed, Spec Review Decisions, Plan, Implementation, PR Review); a push failure is reported with the local path and the success move is still made. In `--local` the driver prints a `board` stage before `knowledge` with the actions for the session to perform with the Notion MCP, verifies `ticket.md` between steps and ends with a `--verify` step; a separate-process run does the same through the shared board module with `NOTION_TOKEN`. Every board action lands in the run's trace with the Status before and after, and every report starts with the ticket, the moves, the pages pushed and the working folder.

  `kit init --board <Feature Board URL>` writes `aspira.json` (with `--releases` for the Releases page), `kit doctor` checks it, and `kit next [<ticket>]` prints a ticket's Status with the Playbook step, command and owner. `kit playbook` renders the Playbook section of From Idea to Release from the same table.

### Patch Changes

- fa4b805: Agents: every output lands in the ticket's working folder. The PR reviewer writes a local review to `<repo>/.work/<ticket>/pr-review/` (the ticket folder is the branch without its type prefix) and ignores `.work/`, not `.pr-review/`. The implementor builds a ticket from `.work/<ticket>/spec.md` instead of `.implement/<key>/spec.md`, and its commits cite the ticket's Notion URL when `ticket.md` beside the spec names one.
- 01c1b4c: Agents: the shared `agent-common` package gains the two modules the ticket-aware skills build on. `lib/board` is the one client for a product's Feature Board in Notion: it resolves a ticket by ID or URL, moves it between statuses (refusing a move from the wrong status), sets Dev and PR, and pushes or pulls the ticket's child pages such as Spec and Plan. `lib/notion-markdown` converts Notion markdown to plain markdown and plain markdown to Notion blocks, both ways deterministic, so a pulled spec and a pushed plan keep every heading, list item, table cell and code line. No skill uses them yet; that wiring is the next change.
- 95c4fbc: Every list the agents hand to a person is sorted, explained and comes with a recommendation. Findings from the spec reviewer, the spec writer and the PR reviewer, and the planner's readiness problems, are ordered critical, high, medium, low, info, under a header whose count equals the items below it. Every finding carries a plain-English "What this means" line before its evidence. Every decision left to the author (spec review author decisions, planner decisions, the implementor's assumptions) names its options, a recommended option with one sentence of reasoning and why it is the author's call, and is rendered as checkboxes in trace/decisions.md; the next run of the same stage reads a ticked option and records it in review.json as the author's decision. The implementor's assumptions are shown as the recommended option already taken. The PR comment lists every finding in severity order. Each agent's instructions.md says how to report, and the skill-rules tests pin those sentences.
- 3701df3: Implementor: the final verification writes down what the build changed and learned. The procedure's final verification now lists every dependency the build added (a manifest diff between the branch base and HEAD, each addition flagged native when the installed package carries native code and by its Approved Technologies status in the loaded knowledge), rewrites every mid-build notes file from the code at HEAD or deletes it (each backticked identifier checked with `git grep -F`, renames corrected, missing ones removed, a header with the commit SHA), and proposes Slop Repo entries for the bugs it fixed or says why none would recur. The verification output requires `dependenciesAdded`, `notesRewritten` and `slopEntries` (with `slopJustification` when empty): the `--local` driver computes the findings, puts them in the verification prompt and checks the output against the tree, and the cloud agent records the same shape through a new `record-verification` tool that `publish-branch` requires.
- 0331cef: pr-reviewer launches again as a cloud agent: the round plan that `pr-debator` runs inside the eve workflow body now lives in a pure module (`agent/lib/plan.ts`) with no Node.js builtin in its import graph, and the `--local` driver imports it instead of the other way round, so eve's workflow bundle no longer refuses `node:fs/promises` at startup. A new test runs `eve build`, the same bundling `eve invoke` and `eve dev` do, so a builtin import reachable from the workflow body fails in CI rather than on launch. Every agent launcher's `agent_json` uses a function instead of an inline `$(case …)`, which bash 3.2 (macOS `/bin/bash`) mis-parsed into a syntax error on every start; the six skill tests now check the `agent.json` each run writes.
- 70013cb: pr-reviewer sends less context, stops when the verdict is settled, can re-review a delta, and takes a budget. Before round one, `load-pr` builds one packet (the diff, every changed file at HEAD with large files as their changed hunks, the changed paths, the PR, the required reading) that every seat's prompt starts with, so the seats stop reading changed files one call at a time and every call shares a cache prefix. The seats and Quinn get `read_files` (many files in one call) and `search` (grep with two lines of context), are told to batch their reads, and are capped at `MAX_SEAT_CALLS` tool calls a round (default 8). A seat is agreed once Quinn has ruled on its findings, fixed or not, and a round with no dispute and no new finding ends the review; the round cap stays as a ceiling. `--since <previous review dir>` re-reviews only what changed since the head that review recorded: the seats say which previous findings the delta fixes and raise new ones only on the delta, and `findings.md` gains a previous-findings table and a new-findings section. `review.md`, `findings.md` and the PR comment carry the base and head sha the verdict applies to. `--max-cost <USD>` (default `MAX_COST_USD`) stops a cloud run after the call that crosses it and exports what exists as incomplete, and the launcher prints an estimate (diff size, seats, round cap, a dollar range from this package's previous `cost.md` files) before a cloud run unless `--yes`. `cost.md` adds calls per seat per round, the packet size, the cache-read share and the budget. Both the agent and `--local` run the same loop. Also fixes a second local review of a repo that ignores `.work/` failing on `git add`.
- 8b4e957: pr-reviewer's shared packet is an index of the change, not the change. It holds the PR description, `REQUIRED.md`, and one line per changed file with its path, added and deleted lines, an area tag from its path (api, db-migration, web-ui, mobile, lib, test, e2e, docs, config, infra) and the symbols its hunks touch; no diff hunks and no file bodies, so on nomnomzz PR #3 (68 files, 12,448 changed lines) it is under 15,000 tokens instead of 185,000. Each seat picks the files its lens needs from the index and fetches their hunks with the new `read_diff(paths)` tool and the surrounding code with `read_files(paths)`, one batch each, into its own context; Quinn fetches only what findings cite. The packet-wide character cap and the per-file excerpt rule are gone (file truncation stays in `read_files` and `read_diff`), and `--local` maps `read_diff` to the work directory's `pr.patch`.
- c3da657: pr-reviewer launches again: `load-pr` read each seat's `persona.md` (and previous reviews' `cost.md`) from a path built from its own module location, which at launch is eve's compiled snapshot under `.eve/dev-runtime/snapshots/…`, where no authored file exists, so every run died in `load-pr`. Host-side reads now resolve the real package directory from the snapshot location (`agent/lib/package-dir.ts`), and a new test builds eve's own snapshot plan for the package and requires every file the runtime opens at launch to exist where the runtime will look, so a renamed or forgotten file fails in CI rather than on the first run.
- 886224f: pr-reviewer's seven review sessions share one cached prefix. Each seat's system prompt is now the shared prefix, the packet and the review instructions that are the same for every seat, resolved per session from the context `load-pr` writes, and the persona follows it in the message instead of leading as a static `instructions.md`; the `--local` prompt files take the same order. The Gateway's automatic caching puts the breakpoint at the end of the system prompt, which is the end of that block, and one warm-up call writes it before the six seats run in parallel. With `--max-cost`, the launcher and `pr-debator` refuse before any model call when one round is estimated above the budget, naming both numbers. `cost.md` adds round-one cache writes per seat.

## 0.4.2

## 0.4.1

## 0.4.0

## 0.3.0

### Minor Changes

- 9e1b4e5: `kit add auth` writes a base Better Auth setup into a Next.js project: server config, client, session helpers, auth emails, Redis and Prisma clients, the route handler, and `.env.example` keys. Options: `--no-passkey`, `--expo <scheme>`. Existing files are kept. CLI errors now print one line instead of a stack trace.

## 0.2.1

## 0.2.0

### Patch Changes

- adcc8e7: `kit init` writes a registry-only `.npmrc` and points at `~/.npmrc` for the token, since pnpm 12 does not expand `${VAR}` in `.npmrc`. `--dry-run` no longer writes files.

## 0.1.0

### Minor Changes

- d898b86: Initial release: the ui library with tokens, docs, and MCP server; shared eslint, tsconfig, prettier, and agent config; the kit CLI.
