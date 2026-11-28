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

`reconcile` seeds an accepted-only command before runner start, opens F11,
confirms abandon with `y`, and verifies the runner returns
`COMMAND_ABANDONED`; see `docs/evidence/p0-pty/2026-11-28-pty-reconcile.md`.

`subagent-extension.ts` runs a real `createAgentSession` child with a slow tool,
feeds its real `tool_execution_start/end` events into the parent widget, and
opens an Inspector overlay with F3. F4 starts the run; Escape closes the
Inspector (and only cancels when no overlay is focused). F5 stops, F6 steers.

## Stop / steer / Escape

```bash
python3 control_pty_probe.py steer 120 40
python3 control_pty_probe.py stop 120 40
python3 control_pty_probe.py escape 120 40
python3 control_pty_probe.py inspector-esc 120 40
python3 control_pty_probe.py reconcile 120 40
```

The slow tool is cooperative: it listens to the abort signal so stop/Esc can
verify `tool-aborted` and no `done` canary. `inspector-esc` verifies that Esc
closes the Inspector without cancelling the run.

## Doctor / cleanup / takeover

- `F7`: open the read-only launch doctor report (`P0_DOCTOR <status>`).
- `F8`: after doctor, confirm cleanup with `y`; only pending/interrupted/unknown
  launches are eligible. Writes `cleanup.json`, releases the lease, stops the
  runner.
- `F9`: confirm controller takeover; acquires epoch+1, reconnects the event
  stream and rebinds the facade executor.
- `F10`: simulate a transport drop; the event stream reconnects from its
  watermark and emits `event-reconnect`.
- `F11`: reconcile the first accepted-only command; requires `y`; writes
  `commands.jsonl.reconciliations.jsonl` and verifies `COMMAND_ABANDONED`.

`subagent-extension.ts` sends stop/steer through `src/runtime/control.ts`; the
PTY evidence records `cancel-receipt-*`, `steer-receipt-*`, `receipt-*` and
`runtime-terminal` canaries.


