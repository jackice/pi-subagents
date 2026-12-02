---
name: subagent-driven-development
description: Drive an approved plan through a trusted worktree, fresh subagents, review packages, and correlated SDD nodes.
---

# Subagent-driven development

Use this skill only for an approved plan with explicit file ownership and acceptance criteria.

## 1. Prepare the trusted workspace

- The trusted host, not the model, creates the independent git worktree.
- Record the worktree path, base commit, delivery id, and allowed roles.
- Do not run in the parent cwd for mutating background work.

## 2. Execute fixed steps

- Use the `subagent` tool for worker/tester/reviewer runs.
- Read-only review roles stay `reviewer`, `spec-reviewer`, `quality-reviewer`.
- Bind each step to a role schema and a stable correlation id.
- Do not evaluate arbitrary JavaScript or create new workflow engines.

## 3. Record nodes

- Store nodes under `.pi/sdd/<delivery-id>/runtime-nodes.jsonl`.
- Each node records role, schema hash, correlation, runId, attemptId, state, structured output, verdict.
- Missing or invalid schema/result blocks the step; do not infer PASS.

## 4. Review handoff

- Build a review package from the worktree:
  - `HEAD`;
  - `git status --short`;
  - `git diff HEAD`;
  - changed files and SHA-256.
- Give the reviewer the package path, not the entire diff in chat.
- Fresh reviewer for a new round; repair then re-review.
- No automatic merge or automatic cleanup.

## 5. Completion

- A step is `ok` only for terminal `succeeded`.
- `cancelled` maps to stopped, `interrupted` to interrupted, unknown availability to detached.
- A review verdict never substitutes for run state.
- Report unresolved nodes and blocked recovery explicitly.
