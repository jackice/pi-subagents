# P0-D probes

Minimal claim, process identity, UDS framing and kill-scenario evidence.

## Run

```bash
node claim-ipc.mjs
node kill-scenarios.mjs
```

No external dependencies; Node built-ins only. The scripts create temporary
directories and remove them.

Not covered: real SDK executor, admission transactions, fsync, launch-intent
crash windows, controller lease/auth, live-process reconnect, process-group
cleanup, multi-runner capacity.
