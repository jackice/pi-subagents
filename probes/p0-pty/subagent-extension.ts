import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createControlRuntime } from '../../src/runtime/control.ts';
import { CommandJournal } from '../../src/runtime/command-journal.ts';
import { DurableJournal } from '../../src/runtime/journal.ts';
import { ControllerLeaseStore, startLeaseRenewal, type LeaseRecord } from '../../src/runtime/lease.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';
import { doctorLaunch } from '../../src/runtime/doctor.ts';
import { RemoteControlExecutor, UdsClient, type UdsEventFrame } from '../../src/transport/uds.ts';
import { UdsEventStream } from '../../src/transport/event-stream.ts';

const canary = process.env.P0_SUBAGENT_CANARY;
const childRoot = process.env.P0_SUBAGENT_ROOT;
const journalRoot = process.env.P0_JOURNAL_ROOT;
const slowMs = Number(process.env.P0_SLOW_MS ?? 600);
const runnerMain = fileURLToPath(new URL('../../src/runner/runner-main.ts', import.meta.url));

const run = {
  runId: null,
  attemptId: null,
  state: 'idle',
  tools: [],
  transcript: [],
  finalText: null,
  stopped: false,
  steers: 0,
  inspectorOpen: false,
  inputUnsubscribe: null,
  runtime: null,
  handle: null,
  commandSeq: 0,
  lastSteerCommandId: null,
  receipts: [],
  client: null,
  stream: null,
  runner: null,
  leaseStore: null,
  lease: null,
  renewal: null,
  done: null,
  launchDir: null,
  identityPath: null,
  resultPath: null,
  eventsPath: null,
  socketPath: null,
  commandsPath: null,
  lastDoctor: null,
  dropped: false,
};

function writeCanary(name, content = name) {
  writeFileSync(`${canary}.${name}`, content, 'utf8');
}

function renderHud(ctx) {
  const lines = [
    `P0_SUBAGENT_${run.state.toUpperCase()}`,
    `run=${run.runId ?? 'none'} tools=${run.tools.length} steers=${run.steers}`,
  ];
  for (const tool of run.tools.slice(-2)) lines.push(`tool=${tool.name}:${tool.phase}`);
  ctx.ui.setWidget('p0-subagent', lines);
}

function appendTranscript(line) {
  run.transcript.push(line);
  if (run.transcript.length > 60) run.transcript.splice(0, run.transcript.length - 60);
}

function disarmEscape() {
  run.inputUnsubscribe?.();
  run.inputUnsubscribe = null;
}

function armEscape(ctx) {
  disarmEscape();
  run.inputUnsubscribe = ctx.ui.onTerminalInput((data) => {
    if (data === '\x1b' && run.state === 'running' && !run.inspectorOpen) {
      void requestStop(ctx, 'escape');
      return { consume: true };
    }
    return undefined;
  });
}

async function waitForFile(file, timeoutMs = 10_000) {
  const started = Date.now();
  const { promise, resolve, reject } = Promise.withResolvers();
  const tick = async () => {
    try {
      await readFile(file, 'utf8');
      resolve(undefined);
    } catch {
      if (Date.now() - started > timeoutMs) reject(new Error(`timeout waiting for ${file}`));
      else setTimeout(tick, 25);
    }
  };
  await tick();
  return promise;
}

function finishRunnerDone() {
  run.done?.resolve?.(undefined);
  run.done = null;
}

async function completeRuntime(state) {
  if (run.runtime === null || run.handle === null) return;
  try {
    run.runtime.complete(run.handle, state);
  } catch {
    // The run may already be terminal from a cancel.
  }
}

function handleRunnerSnapshot(frame: UdsEventFrame, ctx) {
  if (run.dropped) {
    run.dropped = false;
    appendTranscript('[event] reconnected');
    writeCanary('event-reconnect');
  }
  handleRunnerEvent(frame, ctx);
}

function handleRunnerEvent(frame: UdsEventFrame, ctx) {
  const event = frame.event;
  if (event === null || typeof event !== 'object' || !('type' in event) || typeof event.type !== 'string') return;
  if (event.type === 'snapshot') {
    if (typeof event.state === 'string') {
      run.state = event.state === 'succeeded' ? 'done' : event.state;
      renderHud(ctx);
    }
    return;
  }
  if (event.type === 'tool_start' && typeof event.toolName === 'string') {
    run.tools.push({ name: event.toolName, phase: 'start' });
    appendTranscript(`[tool] ${event.toolName} start`);
    renderHud(ctx);
    writeCanary(`tool-start-${event.toolName}`);
    return;
  }
  if (event.type === 'tool_aborted') {
    writeCanary('tool-aborted');
    return;
  }
  if (event.type === 'tool_end' && typeof event.toolName === 'string') {
    const tool = run.tools.find((item) => item.name === event.toolName && item.phase === 'start');
    if (tool) tool.phase = event.isError === true ? 'error' : 'end';
    appendTranscript(`[tool] ${event.toolName} ${event.isError === true ? 'error' : 'end'}`);
    renderHud(ctx);
    writeCanary(`tool-end-${event.toolName}`);
    return;
  }
  if (event.type === 'assistant' && typeof event.text === 'string' && event.text.length > 0) {
    run.finalText = event.text;
    appendTranscript(`[assistant] ${event.text}`);
    return;
  }
  if (event.type === 'steer_delivered') {
    appendTranscript('[steer] delivered');
    writeCanary('steer-delivered');
    if (run.runtime !== null && run.handle !== null && run.lastSteerCommandId !== null) {
      run.runtime.noteSteerDelivered(run.handle, run.lastSteerCommandId);
    }
    return;
  }
  if (event.type === 'state' && typeof event.state === 'string') {
    if (event.state === 'succeeded') {
      run.state = 'done';
      void completeRuntime('succeeded');
    } else if (event.state === 'failed') {
      run.state = 'error';
      void completeRuntime('failed');
    } else {
      run.state = event.state;
    }
    renderHud(ctx);
  }
}

async function requestStop(ctx, reason) {
  if (run.state !== 'running' && run.state !== 'cancelling') return;
  if (run.stopped) return;
  run.stopped = true;
  run.state = 'cancelling';
  appendTranscript(`[stop] requested by ${reason}`);
  renderHud(ctx);
  writeCanary(`stop-request-${reason}`);
  try {
    if (run.runtime !== null && run.handle !== null) {
      const commandId = `cancel-${reason}-${++run.commandSeq}`;
      const receipt = await run.runtime.cancel(run.handle, commandId);
      run.receipts.push(receipt);
      writeCanary(`cancel-receipt-${receipt.state}`, receipt.reason ?? '');
      const snapshot = await run.runtime.waitForTerminal(run.handle);
      writeCanary(`cancel-receipt-${receipt.state}`, receipt.reason ?? '');
      run.state = snapshot.state === 'interrupted' ? 'interrupted' : 'cancelled';
    } else {
      run.state = 'cancelled';
    }
  } catch (error) {
    appendTranscript(`[stop] error ${String(error)}`);
    writeCanary('abort-error', String(error));
    run.state = 'interrupted';
  }
  appendTranscript(`[stop] ${run.state} by ${reason}`);
  renderHud(ctx);
  writeCanary(`cancelled-${reason}`);
}

async function steer(ctx) {
  if (run.state !== 'running' || run.runtime === null || run.handle === null) {
    writeCanary('steer-rejected', run.state);
    return;
  }
  const commandId = `steer-${++run.commandSeq}`;
  const receipt = await run.runtime.steer(run.handle, commandId, 'P0_STEER_MESSAGE');
  run.steers += 1;
  run.lastSteerCommandId = commandId;
  run.receipts.push(receipt);
  appendTranscript(`[steer] ${receipt.commandId}:${receipt.state}`);
  renderHud(ctx);
  writeCanary(`steer-receipt-${receipt.state}`, receipt.reason ?? '');
}

async function confirmAction(ctx, title, lines) {
  return ctx.ui.custom(
    (_tui, _theme, _keybindings, done) => ({
      render: (width) => {
        const limit = Math.max(1, width);
        return [title, ...lines, 'y confirm · n/Esc cancel'].map((line) => line.slice(0, limit));
      },
      invalidate: () => {},
      handleInput: (data) => {
        if (data === 'y' || data === 'Y') done(true);
        else if (data === 'n' || data === 'N' || data === '\x1b') done(false);
      },
    }),
    { overlay: true },
  );
}

function doctorReport() {
  if (run.launchDir === null) return undefined;
  return doctorLaunch({
    launchDir: run.launchDir,
    ...(run.identityPath === null ? {} : { identityPath: run.identityPath }),
    ...(run.resultPath === null ? {} : { resultPath: run.resultPath }),
    ...(run.eventsPath === null ? {} : { eventsPath: run.eventsPath }),
  });
}

async function showDoctor(ctx) {
  const report = doctorReport();
  if (report === undefined) {
    writeCanary('doctor-missing');
    appendTranscript('[doctor] no launch directory');
    renderHud(ctx);
    return;
  }
  run.lastDoctor = report;
  writeCanary(`doctor-${report.status}`);
  await ctx.ui.custom(
    (_tui, _theme, _keybindings, done) => ({
      render: (width) => {
        const limit = Math.max(1, width);
        return [
          `P0_DOCTOR ${report.status}`,
          `safeToRelaunch=${report.safeToRelaunch} events=${report.evidence.eventCount}`,
          ...report.findings.map((line) => `finding: ${line}`),
          ...report.actions.map((line) => `action: ${line}`),
          'Esc close',
        ].map((line) => line.slice(0, limit));
      },
      invalidate: () => {},
      handleInput: (data) => {
        if (data === '\x1b' || data === 'escape') done('closed');
      },
    }),
    { overlay: true },
  );
  writeCanary('doctor-closed');
}

async function cleanupLaunch(ctx) {
  const report = doctorReport();
  if (report === undefined) {
    writeCanary('cleanup-rejected', 'missing launch');
    return;
  }
  if (!['pending', 'interrupted', 'unknown'].includes(report.status)) {
    appendTranscript(`[cleanup] rejected status=${report.status}`);
    writeCanary('cleanup-rejected', report.status);
    renderHud(ctx);
    return;
  }
  const approved = await confirmAction(ctx, `P0_CLEANUP ${report.status}`, [
    'Confirm the process is dead and workspace side effects are understood.',
    'This records cleanup; it does not relaunch or delete evidence.',
  ]);
  if (approved !== true) {
    writeCanary('cleanup-cancelled', report.status);
    return;
  }
  if (run.launchDir === null) return;
  new LaunchStore(run.launchDir).confirmCleanup({ confirmedBy: 'pty-user', reason: 'doctor-reviewed' });
  run.renewal?.stop();
  run.renewal = null;
  run.stream?.stop();
  run.stream = null;
  run.client?.close();
  run.client = null;
  run.runtime?.dispose();
  run.runtime = null;
  run.handle = null;
  if (run.runner !== null && run.runner.exitCode === null && run.runner.signalCode === null) run.runner.kill('SIGKILL');
  run.runner = null;
  if (run.leaseStore !== null && run.lease !== null) run.leaseStore.release(run.lease.leaseId);
  run.leaseStore = null;
  run.lease = null;
  appendTranscript('[cleanup] confirmed by user');
  writeCanary('cleanup-confirmed', report.status);
  renderHud(ctx);
}

async function reconcileAcceptedCommand(ctx) {
  if (run.commandsPath === null) {
    writeCanary('reconcile-rejected', 'missing commands path');
    return;
  }
  const journal = new CommandJournal(run.commandsPath);
  const target = [...journal.load().values()].find((record) => record.state === 'accepted' && journal.reconciliation(record.commandId) === undefined);
  if (target === undefined) {
    writeCanary('reconcile-none');
    appendTranscript('[reconcile] no accepted-only command');
    renderHud(ctx);
    return;
  }
  const approved = await confirmAction(ctx, `P0_RECONCILE ${target.commandId}`, [
    `Command ${target.commandId} was accepted but has no terminal result.`,
    'Confirm abandon; no automatic retry. A new commandId is required.',
  ]);
  if (approved !== true) {
    writeCanary('reconcile-cancelled', target.commandId);
    return;
  }
  const record = journal.reconcile(target.commandId, 'abandon', 'pty-user', 'pty-reviewed');
  appendTranscript(`[reconcile] ${record.commandId} ${record.decision}`);
  writeCanary('reconcile-confirmed', record.commandId);
  if (run.client !== null && run.lease !== null) {
    const executor = new RemoteControlExecutor(run.client, { leaseId: run.lease.leaseId, epoch: run.lease.epoch });
    try {
      await executor.steer(target.payload, target.commandId);
      writeCanary('reconcile-runner-unexpected');
    } catch (error) {
      writeCanary('reconcile-runner-denied', String(error));
    }
  }
  renderHud(ctx);
}

async function takeoverController(ctx) {
  if (run.runtime === null || run.handle === null || run.lease === null || run.leaseStore === null || run.socketPath === null) {
    writeCanary('takeover-rejected', run.state);
    return;
  }
  const nextEpoch = run.lease.epoch + 1;
  const approved = await confirmAction(ctx, `P0_TAKEOVER epoch ${nextEpoch}`, [
    'Invalidate the current controller and attach this UI with a higher epoch.',
    'The old controller will receive STALE_EPOCH.',
  ]);
  if (approved !== true) {
    writeCanary('takeover-cancelled');
    return;
  }
  const nextLease = run.leaseStore.acquire({
    leaseId: `lease-${run.runId}-${nextEpoch}`,
    epoch: nextEpoch,
    sessionId: run.runId,
    nonce: 'pty-takeover',
  }, { takeover: true, ttlMs: 60_000 });
  run.stream?.stop();
  run.stream = null;
  run.client?.close();
  run.client = null;
  const client = new UdsClient(run.socketPath);
  run.client = client;
  const stream = new UdsEventStream({
    client,
    auth: { leaseId: nextLease.leaseId, epoch: nextLease.epoch },
    onEvent: (frame) => handleRunnerEvent(frame, ctx),
    onSnapshot: (frame) => handleRunnerSnapshot(frame, ctx),
    onGap: (frame) => {
      appendTranscript(`[event] gap ${JSON.stringify(frame.event)}`);
      writeCanary('event-gap');
    },
    onReconnect: () => {
      run.dropped = false;
      appendTranscript('[event] reconnected');
      writeCanary('event-reconnect');
      renderHud(ctx);
    },
  });
  run.stream = stream;
  await stream.start();
  run.runtime.rebindExecutor(run.handle, new RemoteControlExecutor(client, { leaseId: nextLease.leaseId, epoch: nextLease.epoch }));
  run.lease = nextLease;
  run.renewal?.stop();
  run.renewal = startLeaseRenewal(run.leaseStore, nextLease, {
    ttlMs: 60_000,
    intervalMs: 20_000,
    onError: (error) => writeCanary('lease-renewal-failed', String(error)),
  });
  appendTranscript(`[takeover] epoch ${nextEpoch}`);
  writeCanary('takeover-confirmed', String(nextEpoch));
  renderHud(ctx);
}

async function executeChild(ctx) {
  if (run.state === 'running' || run.state === 'cancelling') return;
  run.runId = randomUUID();
  run.state = 'running';
  run.tools = [];
  run.transcript = [`[run] ${run.runId}`];
  run.finalText = null;
  run.stopped = false;
  run.steers = 0;
  run.runtime = null;
  run.handle = null;
  run.commandSeq = 0;
  run.lastSteerCommandId = null;
  run.receipts = [];
  run.dropped = false;
  renderHud(ctx);
  writeCanary('started', run.runId);
  armEscape(ctx);

  const base = path.join(childRoot, run.runId);
  const cwd = path.join(base, 'work');
  const agentDir = path.join(base, 'agent');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const socketPath = path.join('/tmp', `p0-${run.runId.slice(0, 8)}.sock`);
  const readyPath = path.join(base, 'ready.json');
  const identityPath = path.join(base, 'identity.json');
  const resultPath = path.join(base, 'result.json');
  const manifestPath = path.join(base, 'manifest.json');
  const commandsPath = path.join(base, 'commands.jsonl');
  run.commandsPath = commandsPath;
  const attemptId = randomUUID();
  const nonce = randomUUID();
  run.attemptId = attemptId;
  run.launchDir = path.join(base, 'launch');
  run.identityPath = identityPath;
  run.resultPath = resultPath;
  run.eventsPath = path.join(base, 'events.jsonl');
  run.socketPath = socketPath;
  const launchStore = new LaunchStore(run.launchDir);
  launchStore.createIntent({ runId: run.runId, attemptId, nonce, manifestPath });

  const leaseStore = new ControllerLeaseStore(path.join(base, 'lease'));
  const lease: LeaseRecord = leaseStore.acquire({
    leaseId: `lease-${run.runId}`,
    epoch: 1,
    sessionId: run.runId,
    nonce: 'pty-controller',
  }, { ttlMs: 60_000 });
  run.leaseStore = leaseStore;
  run.lease = lease;
  run.renewal = startLeaseRenewal(leaseStore, lease, {
    ttlMs: 60_000,
    intervalMs: 20_000,
    onError: (error) => {
      appendTranscript(`[lease] renewal failed ${String(error)}`);
      writeCanary('lease-renewal-failed', String(error));
    },
  });
  if (process.env.P0_ACCEPTED_ONLY === '1') {
    new CommandJournal(commandsPath).append({
      commandId: 'pty-accepted-only',
      kind: 'steer',
      payload: 'P0_NOT_EXECUTED',
      state: 'accepted',
      timestamp: Date.now(),
    });
  }
  await writeFile(manifestPath, JSON.stringify({
    socketPath,
    readyPath,
    identityPath,
    resultPath,
    leasePath: path.join(base, 'lease', 'controller.json'),
    cwd,
    agentDir,
    prompt: 'Run the slow child tool.',
    slowMs,
    eventsPath: path.join(base, 'events.jsonl'),
    commandsPath,
    launchDir: path.join(base, 'launch'),
    runId: run.runId,
    attemptId,
    nonce,
  }, null, 2), 'utf8');

  const child = spawn(process.execPath, [runnerMain, manifestPath], {
    cwd: path.dirname(runnerMain),
    stdio: 'inherit',
  });
  run.runner = child;
  const done = Promise.withResolvers();
  run.done = done;
  const killAfter = Number(process.env.P0_KILL_RUNNER_MS ?? 0);
  if (Number.isSafeInteger(killAfter) && killAfter > 0) {
    const timer = setTimeout(() => child.kill('SIGKILL'), killAfter);
    timer.unref?.();
  }
  child.once('exit', (code, signal) => {
    if (run.done === null) return;
    writeCanary('runner-exit', `${code ?? 'null'}:${signal ?? 'null'}`);
    if (run.state !== 'done' && run.state !== 'error') run.state = 'error';
    finishRunnerDone();
  });

  try {
    await waitForFile(readyPath);
    const client = new UdsClient(socketPath);
    run.client = client;
    const stream = new UdsEventStream({
      client,
      auth: { leaseId: lease.leaseId, epoch: lease.epoch },
      onEvent: (frame) => handleRunnerEvent(frame, ctx),
      onSnapshot: (frame) => handleRunnerSnapshot(frame, ctx),
      onGap: (frame) => {
        appendTranscript(`[event] gap ${JSON.stringify(frame.event)}`);
        writeCanary('event-gap');
      },
      onReconnect: () => {
        run.dropped = false;
        appendTranscript('[event] reconnected');
        writeCanary('event-reconnect');
        renderHud(ctx);
      },
    });
    run.stream = stream;
    await stream.start();
    const executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    const journal = journalRoot === undefined || journalRoot.length === 0 ? undefined : new DurableJournal(journalRoot);
    const controlRuntime = createControlRuntime(journal === undefined ? {} : { journal });
    run.runtime = controlRuntime;
    run.handle = controlRuntime.spawn({ task: 'P0 child session', executor });
    controlRuntime.subscribe((event) => {
      if (event.snapshot !== undefined) {
        run.state = event.snapshot.state === 'succeeded'
          ? 'done'
          : event.snapshot.state === 'failed'
            ? 'error'
            : event.snapshot.state;
        renderHud(ctx);
      }
      if (event.type === 'control' && event.receipt !== undefined) {
        run.receipts.push(event.receipt);
        appendTranscript(`[control] ${event.receipt.commandId}:${event.receipt.state}`);
        writeCanary(`receipt-${event.receipt.state}`, event.receipt.reason ?? '');
        renderHud(ctx);
      }
      if (event.type === 'terminal') {
        writeCanary('runtime-terminal');
        finishRunnerDone();
      }
    });
    await done.promise;
  } catch (error) {
    appendTranscript(`[runner] error ${String(error)}`);
    writeCanary('runner-error', String(error));
    run.state = 'error';
  } finally {
    if (!run.stopped) {
      const terminal = run.runtime !== null && run.handle !== null
        ? run.runtime.inspect(run.handle.runId)?.state
        : undefined;
      if (terminal === undefined || (terminal !== 'succeeded' && terminal !== 'failed')) {
        await completeRuntime(run.state === 'error' ? 'failed' : 'succeeded');
      }
      if (run.state === 'error') {
        writeCanary('failed', run.finalText ?? '');
      } else {
        run.state = 'done';
        writeCanary('done', run.finalText ?? '');
      }
    }
    renderHud(ctx);
    disarmEscape();
    run.stream?.stop();
    run.stream = null;
    run.client?.close();
    run.client = null;
    run.runtime?.dispose();
    run.runtime = null;
    run.handle = null;
    if (run.runner !== null && run.runner.exitCode === null && run.runner.signalCode === null) {
      run.runner.kill('SIGKILL');
    }
    run.runner = null;
    run.renewal?.stop();
    run.renewal = null;
    if (run.leaseStore !== null && run.lease !== null) run.leaseStore.release(run.lease.leaseId);
    rmSync(socketPath, { force: true });
    run.leaseStore = null;
    run.lease = null;
  }
}

export default function p0SubagentProbe(pi) {
  pi.on('session_start', (_event, ctx) => {
    run.state = 'idle';
    run.transcript = ['[run] idle'];
    ctx.ui.setWidget('p0-subagent', ['P0_SUBAGENT_IDLE', 'F4 run · F5 stop · F6 steer · F11 reconcile · F3 inspector']);
  });

  pi.registerShortcut('f4', {
    description: 'P0 run real child session over UDS',
    handler: async (ctx) => {
      executeChild(ctx).catch((error) => {
        run.state = 'error';
        appendTranscript(`[error] ${String(error)}`);
        renderHud(ctx);
        writeCanary('error', String(error));
        disarmEscape();
      });
    },
  });

  pi.registerShortcut('f5', {
    description: 'P0 stop child session',
    handler: async (ctx) => { await requestStop(ctx, 'shortcut'); },
  });

  pi.registerShortcut('f6', {
    description: 'P0 steer child session',
    handler: async (ctx) => { await steer(ctx); },
  });

  pi.registerShortcut('f7', {
    description: 'P0 launch doctor',
    handler: async (ctx) => { await showDoctor(ctx); },
  });

  pi.registerShortcut('f8', {
    description: 'P0 confirm launch cleanup',
    handler: async (ctx) => { await cleanupLaunch(ctx); },
  });

  pi.registerShortcut('f9', {
    description: 'P0 controller takeover',
    handler: async (ctx) => { await takeoverController(ctx); },
  });

  pi.registerShortcut('f11', {
    description: 'P0 reconcile accepted-only command',
    handler: async (ctx) => { await reconcileAcceptedCommand(ctx); },
  });

  pi.registerShortcut('f10', {
    description: 'P0 simulate transport drop',
    handler: async (ctx) => {
      run.dropped = true;
      run.client?.drop();
      appendTranscript('[event] transport dropped');
      writeCanary('transport-drop');
      renderHud(ctx);
    },
  });

  pi.registerShortcut('f3', {
    description: 'P0 subagent inspector',
    handler: async (ctx) => {
      run.inspectorOpen = true;
      writeCanary('inspector-open');
      try {
        await ctx.ui.custom(
          (_tui, _theme, _keybindings, done) => ({
            render: (width) => {
              const lines = [
                'P0_SUBAGENT_INSPECTOR',
                `run=${run.runId ?? 'none'} state=${run.state} tools=${run.tools.length} steers=${run.steers}`,
                ...run.receipts.slice(-4).map((receipt) => `control ${receipt.commandId}: ${receipt.state}`),
                ...run.tools.map((tool) => `tool ${tool.name}: ${tool.phase}`),
                '--- transcript ---',
                ...run.transcript.slice(-12),
              ];
              const limit = Math.max(1, width);
              return lines.map((line) => line.slice(0, limit));
            },
            invalidate: () => {},
            handleInput: (data) => {
              if (data === '\x1b' || data === 'escape') {
                writeCanary('inspector-esc');
                done('closed');
              }
            },
          }),
          { overlay: true },
        );
      } finally {
        run.inspectorOpen = false;
      }
    },
  });

  pi.on('session_shutdown', () => {
    disarmEscape();
    run.stream?.stop();
    run.stream = null;
    run.client?.close();
    run.runtime?.dispose();
    if (run.runner !== null && run.runner.exitCode === null && run.runner.signalCode === null) {
      run.runner.kill('SIGKILL');
    }
    run.renewal?.stop();
    run.renewal = null;
    if (run.leaseStore !== null && run.lease !== null) run.leaseStore.release(run.lease.leaseId);
    writeCanary('shutdown');
  });
}
