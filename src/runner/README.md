# Session runner process

`session-runner.ts` hosts a real `createAgentSession` child in its own process
and serves control requests over UDS.

## Manifest

```json
{
  "socketPath": "/tmp/.../runner.sock",
  "readyPath": "/tmp/.../ready.json",
  "identityPath": "/tmp/.../identity.json",
  "resultPath": "/tmp/.../result.json",
  "leasePath": "/tmp/.../controller.json",
  "cwd": "/tmp/.../work",
  "agentDir": "/tmp/.../agent",
  "prompt": "Run the slow child tool.",
  "slowMs": 800
}
```

The runner reads the controller lease record at startup. Every `hello`,
`snapshot`, `steer`, and `cancel` request must carry the exact `leaseId` +
`epoch`; stale epochs are rejected with `STALE_EPOCH`.

## State

- `running` before ready.
- `steer` returns `queued`/`delivered` from the child session.
- `cancel` calls `session.abort()`, then writes `result.json` with `cancelled`.
- Prompt completion writes `succeeded` or `failed`.
- `identity.json` records pid, nonce, socket and lease identity.

## Event subscription

After `subscribe`, the runner pushes framed events on the same UDS connection:

- `snapshot` (initial state/tools/steers)
- `tool_start`, `tool_end`, `tool_aborted`
- `assistant`
- `steer_delivered`
- `state` (`running`/`cancelling`/`cancelled`/`succeeded`/`failed`)

Each event has a monotonic `sequence`; the client dispatches them through
`UdsClient.onEvent`. `subscribe` accepts `afterSequence`; the runner replays at
most 256 in-memory events, or sends `gap` + `snapshot` when the watermark is too
old. Event delivery is best-effort; `snapshot`/`result` remain authoritative.


## Limits

- Single child per runner process; no admission/queue/GC.
- Controller-side lease renewal and explicit epoch takeover are supported; the
  runner re-reads the lease on every request. A disconnected controller does not
  stop the child; a new epoch or the same valid lease can reattach.
- UDS socket is `0600` and owner-checked; this is not kernel peer-credential
  authentication.
- Event history is persisted to `events.jsonl` (4 MiB) and launch
  intent/claim/ready is single-writer; duplicate spawn exits 3.
- `doctor-main.ts <launchDir>` is read-only and never auto-relaunches.
- Cleanup requires explicit user confirmation and records `cleanup.json`;
  controller takeover uses a higher lease epoch and `rebindExecutor`.
- Command IDs are persisted in `commands.jsonl`; completed results survive
  restart, accepted-only commands stay `COMMAND_UNKNOWN`.
- `reconcile-main.ts` records user-confirmed abandon/unknown; runner then returns
  `COMMAND_ABANDONED` and requires a new commandId.
- No launch-gap recovery beyond classification, PID-reuse kill proof, or result
  chunking.
