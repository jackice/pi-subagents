# P0 Gate probe

Loads the real `@jackice/pi-approval-gate` 0.2.0 entry as an explicit trusted
extension in a headless child session and checks:

- Gate source is the registered `bash` tool;
- strict policy allows a simple `printf`;
- strict policy denies `rm -rf` with no canary removal;
- uv guard blocks `pip install`;
- no headless approval hangs.

## Setup

```bash
ln -sfn /Users/jackice/.bun/install/global/node_modules node_modules
```

## Run

```bash
node headless.mjs
```

Not covered: R2/R3 spawn races, `!`/user_bash, TERM/KILL descendants, pending
approval resource counts, parent TUI A/B.
