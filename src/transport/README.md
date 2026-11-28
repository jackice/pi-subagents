# UDS runner transport

`uds.ts` provides the length-prefixed JSON transport used by the control facade
integration test.

- 4-byte big-endian length, UTF-8 JSON, 128 KiB limit.
- One request → one reply; request IDs match replies.
- `UdsClient` keeps one connection and rejects all pending requests on close.
- `RemoteControlExecutor` maps `abort()`/`steer()` to `cancel`/`steer` requests.

## Limits

- No authentication, lease/epoch, read-only observers, live reconnect, or
  result chunking yet.
- The runner fixture is a fake executor; it does not host a real Pi child yet.
