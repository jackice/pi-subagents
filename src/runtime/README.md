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

- The journal is durable per attempt, but there is no admission lock, lease
  renewal, epoch takeover beyond `ControllerLeaseStore`, controller
  authentication, or restart controller takeover yet.
- Journal I/O is synchronous; do not treat this as the final performance shape.
- The real child runner is in `src/runner/session-runner.ts`; PTY still uses an
  in-process executor.

