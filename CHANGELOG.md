# Changelog

## 0.0.0-p0.1 - 2026-12-02

### Added

- durable foreground/detached subagent runtime with UDS control;
- resume/follow-up with stable runId and new attempt snapshots;
- owner/session/branch isolation;
- worktree lease manager and trusted `spawn worktree:true`;
- cancel deadline and command idempotency;
- SDD node store, coordinator, fixed chain steps, review packages;
- builtin read-only reviewer/evidence-auditor/oracle templates;
- `/subagents confirm`, `/subagents resume`, `/subagents sdd status`;
- vendored core Superpowers skills with MIT license.

### Changed

- model-facing tool action set frozen to list/run/status/wait/cancel/steer/resume/follow_up/parallel; reuse and outputSchema are facade-only;

- approval gate entry supports source/version checks and fails closed;
- reattach restores snapshot/events and registers unknown availability;
- parallel batches reject `bash` as mutating.

### Known limitations

- Gate R2/R3 pre-spawn race remains upstream (see `docs/upstream/2026-12-02-pi-pre-spawn-abort.md`);
- some G4/F36 stress and migration evidence remains open.
