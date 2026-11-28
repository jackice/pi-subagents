# pi-subagents

Candidate independent Pi extension for durable, foreground and background subagent
delegation.

> Status: **P0 evidence + minimal product reconciliation entry**. Full runtime is
> not implemented. The installed `pi-subagents@0.90.0` remains the production
> implementation until every gate in the implementation plan passes and the owner
> signs off the migration.

## Product entry

```text
/subagents reconcile [<commandId> | --list] [--journal <commands.jsonl>] [--decision abandon|unknown] [--reason <text>]
/subagents doctor [--launch <launchDir>]
/subagents cleanup [--launch <launchDir>] [--reason <text>]
/subagents status
/subagents inspect [<runId>] [--launch <launchDir>] [--events <1-50>]
```

- Requires an interactive TUI and explicit confirmation.
- With no command ID or `--list`, shows unreconciled accepted/unknown commands and reconciles the selection as `abandon`.
- Without `--journal`, searches `<agentDir>/subagents` for the command ID and
  refuses ambiguous matches.
- Writes `commands.jsonl.reconciliations.jsonl`; the runner then refuses the
  command ID with `COMMAND_ABANDONED` or `COMMAND_RECONCILED_UNKNOWN`.
- `/subagents doctor` is read-only: status, findings and actions for a launch; it never signals or cleans processes.
- `/subagents cleanup` requires explicit confirmation, records cleanup for pending/interrupted/unknown launches, and releases a stale controller lease. It does not kill processes or delete evidence.
- `/subagents status` lists discovered runs with doctor status and event count; read-only.
- `/subagents inspect` shows doctor status, result state/length, and redacted event summaries; it never prints result text or tool payloads.
- Does not replace the current package; both cannot own `/subagents` at once.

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

## Non-goals at this stage

- Replacing or uninstalling the current `pi-subagents` package.
- Copying upstream implementation code.
- Paid model calls or production workspace mutations.
