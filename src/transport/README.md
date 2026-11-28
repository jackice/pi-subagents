# UDS runner transport

`uds.ts` provides the length-prefixed JSON transport used by the control facade
integration test.

- 4-byte big-endian length, UTF-8 JSON, 128 KiB limit.
- One request → one reply; request IDs match replies.
- `UdsClient` keeps one connection and rejects all pending requests on close.
- `RemoteControlExecutor` maps `abort()`/`steer()` to `cancel`/`steer` requests.
- Requests carry `{leaseId, epoch}`; the runner validates it with
  `assertLease` and rejects stale/missing leases.

## Limits

- No OS peer-credential authentication, lease renewal, read-only observers,
  live reconnect, or result chunking yet.
- The fake runner fixture and the real session runner are both exercised; the
  PTY probe still hosts its child in-process.
