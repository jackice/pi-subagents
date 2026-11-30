// P0-05 evidence: drive ApprovalGate directly with a real timer, no TUI.
import assert from 'node:assert/strict';
import { ApprovalGate } from '/Users/jackice/dev/src/github.com/jackice/pi-approval-gate/src/gate.ts';

const request = {
  sessionId: 'p0-gate-session',
  toolCallId: 'p0-gate-tool',
  toolName: 'user_bash',
  command: 'rm -rf /tmp/p0-gate-timeout-canary',
  cwd: '/tmp/p0-gate-timeout-work',
  reason: 'critical pattern detected',
  risk: 'high',
};

const timeoutMs = 60;
const gate = new ApprovalGate({ timeoutMs, maxPending: 4 });
let cancelled = 0;
let promptCalls = 0;
const started = performance.now();
const keepAlive = setInterval(() => undefined, 1000);
const result = await gate.request(request, {
  prompt: () => {
    promptCalls += 1;
    return {
      promise: new Promise(() => undefined),
      cancel: () => { cancelled += 1; },
    };
  },
});
const elapsedMs = performance.now() - started;
assert.equal(result.decision, 'timeout');
assert.equal(promptCalls, 1);
assert.equal(cancelled, 1);
assert.equal(result.authorization, undefined);
assert.equal(gate.pendingCount, 0);
assert.ok(elapsedMs >= timeoutMs - 5, `timeout fired too early: ${elapsedMs}`);

// The gate remains usable after a timeout.
let secondCancelled = 0;
const second = gate.request({ ...request, command: 'printf P0_GATE_TIMEOUT_RECOVERY' }, {
  prompt: () => ({ promise: new Promise(() => undefined), cancel: () => { secondCancelled += 1; } }),
});
const secondResult = await second;
clearInterval(keepAlive);
assert.equal(secondResult.decision, 'timeout');
assert.equal(secondCancelled, 1);
assert.equal(gate.pendingCount, 0);

console.log(JSON.stringify({
  timeoutMs,
  elapsedMs: Number(elapsedMs.toFixed(1)),
  first: { decision: result.decision, promptCalls, cancelled, authorization: result.authorization ?? null },
  second: { decision: secondResult.decision, cancelled: secondCancelled },
  pendingCount: gate.pendingCount,
}, null, 2));
