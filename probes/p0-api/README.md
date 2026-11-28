# P0 API probe

Two inline extensions on one session event bus.

## Setup

```bash
ln -sfn /Users/jackice/.bun/install/global/node_modules node_modules
```

## Run

```bash
node event-bus.mjs
```

Checks request/reply, session isolation, and a throwing subscriber. No network,
model calls or user agent directory changes.

Not covered: the future `jackice:subagents:v1:*` protocol, schema/version
limits, epoch/lease rejection, remote wait, packed second extension.
