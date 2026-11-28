# UDS runner transport

`uds.ts` provides the length-prefixed JSON transport used by the control facade
integration test.

- 4-byte big-endian length, UTF-8 JSON, 128 KiB limit.
- One request → one reply; request IDs match replies.
- `UdsClient` keeps one connection and rejects all pending requests on close.
- `RemoteControlExecutor` maps `abort()`/`steer()` to `cancel`/`steer` requests.
- Requests carry `{leaseId, epoch}`; the runner validates it with
  `assertLease` and rejects stale/missing leases.
- `UdsClient.onEvent` receives `subscribe` push frames (tool/assistant/state).
- `RemoteControlExecutor` retries connection-closed/timeout control requests up to
  5 times with the same `commandId`; the runner dedupes them.
- `UdsEventStream` reconnects after disconnect and resumes from `watermark`;
  missed events replay from bounded history, or `gap` + `snapshot` resync.
- Sockets are `0600`; server/client verify owner UID and reject group/other
  access. This is a filesystem boundary, not kernel peer credentials.

## Limits

- No kernel peer-credential check (`getpeereid`/`SO_PEERCRED`), lease renewal
  at the transport, read-only observers, or result chunking yet.
- Event history is in memory (256 events) and is not persisted across runner
  restart.
