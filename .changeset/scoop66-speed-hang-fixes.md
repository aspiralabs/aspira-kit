---
"@aspiralabs/ai": minor
---

Speed and hang fixes from SCOOP-66 (a 91-minute M build whose PR review cost $30.34, more than the build itself):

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
