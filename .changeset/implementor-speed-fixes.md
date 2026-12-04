---
"@aspiralabs/ai": minor
---

Implementor speed fixes from SCOOP-66. That M build took 45 minutes and 684k tokens, with only 5 minutes in subagents. About 20 minutes went to re-running the Docker-backed integration suite inside waves, and the full unit suite ran five times at the end. Each orchestrator stage prompt was about 44 KB.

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
