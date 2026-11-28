# P0 PTY probes

Real PTY UI hook probe for Pi 1.6.1.

## Run

```bash
python3 pty_probe.py 120 40
python3 pty_probe.py 40 30
python3 pty_probe.py 10 20
```

Arguments are terminal width and height. The script starts Pi in a fresh PTY
with an isolated agent directory and session directory, loads
`probe-extension.ts`, waits for the HUD, presses F2, closes the overlay with
Escape, then sends `/quit`.

It records status/widget/update visibility, canaries, exit code and raw output
under a temporary directory. Widths 10 and 2 are expected to fail to reach the
UI on this host; see the evidence summary.

## Real child session + Inspector

```bash
python3 subagent_pty_probe.py 120 40
P0_INSPECT_LIVE=1 python3 subagent_pty_probe.py 120 40
```

`subagent-extension.ts` runs a real `createAgentSession` child with a slow tool,
feeds its real `tool_execution_start/end` events into the parent widget, and
opens an Inspector overlay with F3. F4 starts the run; Escape closes the
Inspector. The default mode opens Inspector after completion; `P0_INSPECT_LIVE=1`
opens it while the tool is still running.

