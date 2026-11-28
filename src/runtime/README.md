# Runtime control facade

`control.ts` implements the in-process cancel/steer/complete slice used by the
P0-06 PTY probe. It is a real module, not a probe global.

## Contract

- `spawn({ task, executor })` returns a `RunHandle` with `runId` + `attemptId`.
- `createControlRuntime({ journal })` persists snapshots and receipts before
  publishing events; `restore(handle, executor?)` rehydrates a run.
- `cancel(handle, commandId)`:
  - command IDs are idempotent for the same kind;
  - different kind or payload returns `rejected: command_id_conflict`;
  - terminal runs reject new commands;
  - receipt goes `accepted` → `delivered`/`unknown`;
  - state goes `running` → `cancelling` → `cancelled`/`interrupted`.
- `steer(handle, commandId, message)`:
  - only while `running`;
  - receipt goes `accepted` → `queued`/`delivered`/`unknown`;
  - `noteSteerDelivered` promotes `queued` to `delivered`;
  - empty messages and 32 pending commands are rejected.
- `complete(handle, state)` commits a terminal state; `succeeded` is rejected
  while cancelling.
- `inspect`, `waitForTerminal`, `subscribe` expose snapshots and events.

## Limits

- The journal is durable per attempt, but there is no admission lock, kernel
  peer authentication, read-only observer, or restart controller takeover.
- Lease renewal and explicit epoch takeover are implemented in
  `ControllerLeaseStore`; runner re-reads the lease per request. UDS sockets are
  `0600` + owner-checked, but this is not kernel peer-credential auth.
- `EventJournal` persists semantic events (4 MiB, append-only); launch
  intent/claim/ready classification is in `LaunchStore`. Unknown launch gaps
  are reported, never auto-relaunched.
- `doctorLaunch` / `src/runner/doctor-main.ts` gives a read-only launch report
  (`missing`/`pending`/`claimed`/`ready`/`terminal`/`interrupted`/`unknown`/
  `cleaned`) with `safeToRelaunch=false`.
- `LaunchStore.confirmCleanup` records explicit user confirmation; `cleaned` is
  a report state, not automatic relaunch authorization. `rebindExecutor` routes
  a running facade to a takeover controller.
- `CommandJournal` persists accepted/completed/unknown command IDs; runner restart
  reuses completed results and refuses accepted-only commands as unknown.
  `reconcile` records user-confirmed abandon/unknown without overwriting evidence.
- Journal I/O is synchronous; do not treat this as the final performance shape.
- The real child runner is in `src/runner/session-runner.ts`; PTY spawns it and
  subscribes to runner events.

