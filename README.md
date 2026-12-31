# pi-subagents

Candidate independent Pi extension for durable, foreground and background subagent
delegation.

> Current candidate: `@jackice/pi-subagents@0.3.19` (see `package.json` and
> `docs/hardening/release-manifest.json`). Earlier 0.1.2/P0–P6 status notes below
> are retained as historical evidence only.

## Current capability matrix

| Surface | Current contract |
|---|---|
| Model tool | `task` with actions `list`, `run`, `status`, `wait`, `cancel`, `steer`, `resume`, `follow_up`; mutating tasks require an independent worktree/managed workspace; foreground cancellation cancels the exact attempt and waits for settlement |
| Trusted Facade v2 | `hello`, `listAgents`, `spawn`, `spawnMany`, `delegate`, `getByOperation`, `list`, `inspect`, `wait`, `cancel`, `steer`, `reuse`, `resume`, `followUp`, `reattach`, `confirmCleanup`, `owner.*`, `workspace.*` |
| Managed workspaces | `workspace.open(operationId, baseOid)` is idempotent per owner+operation and closed is terminal; claims/release/recover/close are owner-authorized; `hello` advertises `managedWorkspace` and `managedArtifactInput` |
| Execution spec | Each attempt persists effective tools/access/workspace/schema/input roots; `resume`/`follow_up` inherit and may only narrow permissions, keep `runId`, and create a new `attemptId` |
| Results & cleanup | Result envelopes are strict (identity, nonce, schema re-verification, non-empty success output); only `stopReason=stop` turns succeed; verified cleanup releases capacity, unproven cleanup keeps the slot `unknown` |
| Observation | HUD/Hub/Transcript use native child sessions; first detached start and reattach expose the same UDS observation stream; historical attempts use a bounded offset index |
| Release facts | `docs/hardening/release-manifest.json` records candidate version, base commit and Pi/UI baseline; generated performance/evidence files keep their original dates as historical |

## Historical production state (2026-11-28, 0.1.2 era)

- `pi-subagents@0.90.0` was removed from the local agent on 2026-11-28 with explicit user authorization.
- At that time production installed `@jackice/pi-subagents@0.1.2` from npm (history only; not the current candidate).
- Backup before removal: `/Users/jackice/.pi/agent/backups/pi-subagents-0.90.0-20261128-121339`.
- The model tool is `task` (single or bounded batch); background runs detach, resume, follow-up, reuse and reattach. Legacy SDD history is read-only via `/subagents sdd status`; new SDD runs go through Workflow v2.
- Rollback commands are in `docs/evidence/p0-pack/2026-11-28-production-switch.md`.

## Product entry

```text
/subagents reconcile [<commandId> | --list] [--journal <commands.jsonl>] [--decision abandon|unknown] [--reason <text>]
/subagents doctor [--launch <launchDir>]
/subagents cleanup [--launch <launchDir>] [--reason <text>]
/subagents status
/subagents inspect [<runId> [--attempt <attemptId>] | --launch <launchDir>] [--events <1-50>]
/subagents list
/subagents dashboard
/subagents history
/subagents confirm <runId>
/subagents resume <runId> [task]
/subagents sdd status <deliveryId>
/subagents cancel <runId>
/subagents steer <runId> <message>
```

- Requires an interactive TUI and explicit confirmation.
- With no command ID or `--list`, shows unreconciled accepted/unknown commands and reconciles the selection as `abandon`.
- Without `--journal`, searches `<agentDir>/subagents` for the command ID and
  refuses ambiguous matches.
- Writes `commands.jsonl.reconciliations.jsonl`; the runner then refuses the
  command ID with `COMMAND_ABANDONED` or `COMMAND_RECONCILED_UNKNOWN`.
- `/subagents doctor` is read-only: status, findings and actions for a launch; it never signals or cleans processes.
- `/subagents cleanup` requires explicit confirmation, records cleanup for pending/interrupted/unknown launches, and releases a stale controller lease. It does not kill processes or delete evidence.
- `/subagents status` lists the attempts visible from the current session branch, without modifying them.
- `/subagents inspect` opens an authorized attempt; use `--attempt` to select a specific historical attempt. `--launch` is the explicit diagnostic view and shows redacted events without result text or tool payloads.
- `/subagents list` shows configured agents and whether the `task` tool is active.
- `/subagents dashboard` groups visible runs by delegation and binds cancel (`c`) and steer (`s`) to the selected attempt. Runs/History `Enter` or `t` opens the exact read-only Transcript; `i` opens the full-width Overview. When a managed controller owns the session, the dashboard is read-only. `/subagents history` opens visible terminal run history.

## Runtime

The `task` tool supports `list`, `run`, `status`, `wait`, `cancel`, `steer`, `resume`, and `follow_up`; `reuse` is facade-only. Multi-task batches use `run` with `tasks[]`.

- Foreground waits in-process; background runs in a detached child process over UDS with `maxConcurrent=2`, `maxQueued=8`, `maxBatch=4`. Queued quota and admission commit share one runtime lock.
- Trusted API `spawn worktree:true` creates an isolated git worktree under a single-writer lease; no automatic merge/cleanup.
- Agents load from `<agentDir>/agents` and, only when trusted, `<cwd>/.pi/agents`; higher-priority roots override by id.
- Child sessions get the agent's exact tool allowlist. `<agentDir>/settings.json` `subagents.agentOverrides` applies model/thinking/tools/skills and inheritance flags; `modelProfiles` expands `@name`, and `modelScope` allow lists are enforced before spawn. Required skills are preloaded; optional skills expose metadata/paths and require `read`; global/project context and a skill catalog can be inherited. Project context is only included when the project is trusted. Agents with `bash` are rejected unless the approval gate loads and is verified.
- Run snapshots persist to `<agentDir>/subagents/runtime/runs.json`; every attempt also writes `runs/<runId>/attempts/<attemptId>/run.json`. Terminal snapshots are immutable (only cleanup evidence may upgrade); completed detached results are adopted after restart with strict envelope validation; unknown attachments stay read-only instead of becoming terminal.
- Runs carry session/branch ownership; history/HUD/list/restore filter by owner.
- `follow_up` continues a succeeded run; `resume` continues a failed/cancelled/interrupted run; both reopen the stored native session in a new attempt with inherited (narrowable-only) effective permissions.
- Facade `reuse` records a new succeeded run from a confirmed source result without starting a session or calling a model; `modelRequests=0`. Reuse validates the admitted schema and workspace content fingerprint (virtual reuse handles cannot be followed up).
- `run` batches up to 4 tasks with atomic admission and input-order results. It rejects mutating agents without an independent worktree/managed workspace.
- Facade `spawn` accepts `outputSchema`; final output must be strict JSON and is validated before the run succeeds. The frozen model-facing tool does not accept `outputSchema`.
- Optional skills are metadata-only and require the `read` tool.
- A compact HUD shows active runs, states, elapsed time, and last tool; it hides when idle.
- `/subagents inspect` opens a live-refreshing custom overlay for runtime or launch records (1s polling); it supports arrow/page scrolling, `/` filtering, and inverse highlighting of matches. Subagent tool results render as compact cards.
- Search highlight style is configurable via `<agentDir>/subagents/settings.json` `ui.highlight`: `inverse` / `bold` / `underline`.
- Dashboard colors and sort are configurable via `<agentDir>/subagents/settings.json` `ui.dashboard`; `o` cycles sort.
- Legacy SDD history under `.pi/sdd/<deliveryId>/` is readable for status; no legacy bind/dispatch/reuse entry is executable.
- Historical limitation (0.1.2 era): Gate R2/R3 pre-spawn race is accepted under `R2R3-DESIGN-01`; see `docs/upstream/2026-12-02-pi-pre-spawn-abort.md`.

## Development pack

```bash
./scripts/install-pi-baseline.sh   # prints pinned Pi 1.6.1 executable
bun run build
npm pack
mkdir -p /tmp/pi-subagents-pack && tar -xzf jackice-pi-subagents-0.1.2.tgz -C /tmp/pi-subagents-pack
PI_CODING_AGENT_DIR=/tmp/pi-subagents-agent pi install /tmp/pi-subagents-pack/package
```

- `bundle/index.js` is built by `bun build`; the tarball contains only `bundle/`, `README.md`, and `package.json`. Skills are never packaged: the package resolves agent skills from `agentDir/skills` and a trusted `cwd/.pi/skills` only, so it cannot collide with user-installed copies.
- Install the extracted directory, not the `.tgz`: Pi records a tarball path as an extension and fails to load it.
- This validates only the product admin shell, not the full runtime or npm registry install.

## Documents

| Path | Purpose |
|------|---------|
| [docs/pi-subagents/pi-subagents-implementation-plan-v1.3.md](docs/pi-subagents/pi-subagents-implementation-plan-v1.3.md) | Single active implementation baseline |
| [docs/compatibility.md](docs/compatibility.md) | P0-01 environment, versions, hashes and export inventory |
| [docs/decisions.md](docs/decisions.md) | Decision log U01–U08 and gate-impacting choices |
| [docs/adr/ADR-000-build-vs-adopt.md](docs/adr/ADR-000-build-vs-adopt.md) | Build vs. fork vs. adopt draft |
| [docs/migration-report.md](docs/migration-report.md) | Per-role P0-A migration inventory and blockers |
| [docs/migration-effective.json](docs/migration-effective.json) | Redacted effective configuration snapshot |
| [docs/implementation-status.md](docs/implementation-status.md) | Gate and task evidence ledger |
| [docs/pi-subagents/archive/](docs/pi-subagents/archive/) | Superseded plans, absent-file registry, legacy native runtime docs |
| [docs/evidence/p0-a/](docs/evidence/p0-a/) | Raw P0-A evidence |
| [docs/evidence/p0-pty/2026-11-28-product-reconcile.md](docs/evidence/p0-pty/2026-11-28-product-reconcile.md) | Product `/subagents reconcile` PTY evidence |
| [docs/evidence/p0-pty/2026-11-28-product-doctor.md](docs/evidence/p0-pty/2026-11-28-product-doctor.md) | Product `/subagents doctor` PTY evidence |
| [docs/evidence/p0-pty/2026-11-28-product-cleanup.md](docs/evidence/p0-pty/2026-11-28-product-cleanup.md) | Product `/subagents cleanup` PTY evidence |
| [docs/evidence/p0-pty/2026-11-28-product-status.md](docs/evidence/p0-pty/2026-11-28-product-status.md) | Product `/subagents status` PTY evidence |
| [docs/evidence/p0-pty/2026-11-28-product-inspect.md](docs/evidence/p0-pty/2026-11-28-product-inspect.md) | Product `/subagents inspect` PTY evidence |
| [docs/evidence/p0-pack/2026-11-28-product-pack-install.md](docs/evidence/p0-pack/2026-11-28-product-pack-install.md) | Product shell pack and isolated install |
| [docs/evidence/p0-runtime/2026-11-28-runtime-core.md](docs/evidence/p0-runtime/2026-11-28-runtime-core.md) | Core runtime implementation and evidence |
| [docs/evidence/p0-runtime/2026-11-28-detached-resume.md](docs/evidence/p0-runtime/2026-11-28-detached-resume.md) | Detached runner and session resume evidence |
| [docs/evidence/p0-runtime/2026-11-28-reattach.md](docs/evidence/p0-runtime/2026-11-28-reattach.md) | Detached reattach evidence |
| [docs/evidence/p0-runtime/2026-11-28-follow-up-reuse.md](docs/evidence/p0-runtime/2026-11-28-follow-up-reuse.md) | Follow-up and reuse evidence |
| [docs/evidence/p0-runtime/2026-11-28-parallel.md](docs/evidence/p0-runtime/2026-11-28-parallel.md) | Parallel read-only batch evidence |
| [docs/evidence/p0-runtime/2026-11-28-overrides-skills.md](docs/evidence/p0-runtime/2026-11-28-overrides-skills.md) | Agent overrides and required skills evidence |
| [docs/evidence/p0-runtime/2026-11-28-inherit-context.md](docs/evidence/p0-runtime/2026-11-28-inherit-context.md) | Context and skill inheritance evidence |
| [docs/evidence/p0-runtime/2026-11-28-model-profiles-scope.md](docs/evidence/p0-runtime/2026-11-28-model-profiles-scope.md) | Model profiles and scope evidence |
| [docs/evidence/p0-runtime/2026-11-28-structured-output.md](docs/evidence/p0-runtime/2026-11-28-structured-output.md) | Structured output validation evidence |
| [docs/evidence/p0-runtime/2026-11-28-optional-skills.md](docs/evidence/p0-runtime/2026-11-28-optional-skills.md) | Optional skill metadata evidence |
| [docs/evidence/p0-runtime/2026-11-28-ui-hud.md](docs/evidence/p0-runtime/2026-11-28-ui-hud.md) | Runtime HUD evidence |
| [docs/evidence/p0-runtime/2026-11-28-inspector-tool-card.md](docs/evidence/p0-runtime/2026-11-28-inspector-tool-card.md) | Inspector and tool-card evidence |
| [docs/evidence/p0-runtime/2026-11-28-inspector-live.md](docs/evidence/p0-runtime/2026-11-28-inspector-live.md) | Live Inspector evidence |
| [docs/evidence/p0-runtime/2026-11-28-inspector-scroll-search.md](docs/evidence/p0-runtime/2026-11-28-inspector-scroll-search.md) | Inspector scroll/search evidence |
| [docs/evidence/p0-runtime/2026-11-28-inspector-highlight.md](docs/evidence/p0-runtime/2026-11-28-inspector-highlight.md) | Inspector search highlighting evidence |
| [docs/evidence/p0-runtime/2026-11-28-rich-ui.md](docs/evidence/p0-runtime/2026-11-28-rich-ui.md) | Rich Inspector/tool-card evidence |
| [docs/evidence/p0-runtime/2026-11-28-run-commands.md](docs/evidence/p0-runtime/2026-11-28-run-commands.md) | Run history/cancel/steer evidence |
| [docs/evidence/p0-runtime/2026-11-28-dashboard.md](docs/evidence/p0-runtime/2026-11-28-dashboard.md) | Two-pane dashboard and inline control evidence |
| [docs/evidence/p0-runtime/2026-11-28-configurable-highlight.md](docs/evidence/p0-runtime/2026-11-28-configurable-highlight.md) | Configurable highlight evidence |
| [docs/evidence/p0-runtime/2026-11-28-dashboard-colors.md](docs/evidence/p0-runtime/2026-11-28-dashboard-colors.md) | Dashboard colors and sort evidence |
| [docs/evidence/p0-runtime/2026-11-28-process-tree.md](docs/evidence/p0-runtime/2026-11-28-process-tree.md) | Descendant cleanup evidence |
| [docs/evidence/p0-runtime/2026-11-28-real-paid.md](docs/evidence/p0-runtime/2026-11-28-real-paid.md) | Real paid model validation |

## Non-goals at this stage

- Copying upstream implementation code.
- Paid model calls or production workspace mutations.
