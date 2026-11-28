# P0-C probes

Minimal foreground / detached / packed executor comparison. Evidence only.

## Setup

```bash
ln -sfn /Users/jackice/.bun/install/global/node_modules node_modules
```

`node_modules` is gitignored and only supplies the installed Pi 1.6.1 packages.

## Run

```bash
node compare.mjs
```

The script:

1. runs `executeAttempt` in the parent (foreground);
2. spawns `runner.mjs` as a child process (detached);
3. runs `npm pack`, extracts the tarball, symlinks peer `node_modules`, and
   spawns the packed `runner.mjs`;
4. compares final text, native tool result, event types and usage.

It records ready handshakes, child PIDs, `ps` RSS and the isolated `auth.json`
contents. It makes no network or paid model calls.

Not covered: clean install, real Pi executable, admission/claim/identity, UDS,
abort/compaction, Gate, real provider.
