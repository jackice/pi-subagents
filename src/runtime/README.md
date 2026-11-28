# Runtime control facade

`control.ts` implements the in-process cancel/steer/complete slice used by the
P0-06 PTY probe. It is a real module, not a probe global.

## Contract

- `spawn({ task, executor })` returns a `RunHandle` with `runId` + `attemptId`.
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

- State and command journal are in memory only.
- No durable journal, fsync, UDS, lease/epoch, cross-process control, or
  restart recovery yet. Those remain P2/P3 work; do not treat this module as the
  production runtime.
