---
'@aspiralabs/ai': minor
---

The agent launcher skills (`/aspira-groomer`, `-spec-writer`, `-planner`, `-implementor`, `-code-analyzer`, `-pr-reviewer`, `-build-feature`, `-visual-verify`) no longer set `disable-model-invocation`: a session sees them and can run an agent locally itself instead of falling back to the cloud. The pr-reviewer README leads with the local skill, and its SKILL.md states the per-seat model defaults (seats opus, Quinn sonnet).
