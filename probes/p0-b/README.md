# P0-B probes

These are evidence probes, not production code. They run against the installed Pi
1.6.1 SDK without modifying the user's Pi agent directory.

## Setup

```bash
# Resolve the installed 1.6.1 packages; node_modules is gitignored.
ln -sfn /Users/jackice/.bun/install/global/node_modules node_modules
```

`node_modules` may point at any Pi 1.6.1 installation; record the actual
`pi --version` in the evidence header.

## Run

```bash
P0B_PI_VERSION=$(~/.bun/bin/pi --version) node sdk-baseline.mjs
node control-and-isolation.mjs
```

Both scripts use `fauxProvider` from `@earendil-works/pi-ai`; they make no
network or paid model calls. They create temporary directories and remove them.

## Scope

- `sdk-baseline.mjs`: `createAgentSession`, isolated resource loader, exact tool
  allowlist, native `read`, authoritative final text, usage.
- `control-and-isolation.mjs`: ambient extension isolation (with control),
  public `tool_call` pre-dispatch block with a write canary, native session
  reopen without replay, native steer during a tool call, two concurrent
  sessions.

Not covered: real provider auth, compaction, abort/dispose cleanup, indirect
tools, cross-process identity, detached runners, pack install, PTY.
