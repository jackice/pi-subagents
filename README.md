# pi-subagents

Candidate independent Pi extension for durable, foreground and background subagent
delegation.

> Status: **P0-A evidence only**. No runtime code exists yet. The installed
> `pi-subagents@0.90.0` remains the production implementation until every gate in
> the implementation plan passes and the owner signs off the migration.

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

## Non-goals at this stage

- Replacing or uninstalling the current `pi-subagents` package.
- Copying upstream implementation code.
- Paid model calls or production workspace mutations.
