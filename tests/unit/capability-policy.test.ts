import assert from 'node:assert/strict';
import test from 'node:test';
import { assertToolIsolation, assertToolSources } from '../../src/runtime/sdk-backend.ts';

test('[T20] active and callable tools must stay inside the agent allowlist', () => {
  const allowlist = new Set(['read', 'grep']);
  assertToolIsolation({ active: ['read'], callable: ['read', 'grep'], allowlist });
  assert.throws(() => assertToolIsolation({ active: ['read', 'bash'], callable: ['read'], allowlist }), /active tools exceed the allowlist: bash/);
  assert.throws(() => assertToolIsolation({ active: ['read'], callable: ['read', 'task'], allowlist }), /callable tools exceed the allowlist: task/);
});

test('[T20] tool sources must be builtin, inline, or an extension declared by the agent', () => {
  const allowlist = new Set(['read', 'bash']);
  const session = (sources: Array<{ name: string; sourceInfo?: { path?: string; source?: string } }>) => ({ getAllTools: () => sources });
  assertToolSources(session([
    { name: 'read', sourceInfo: { source: 'builtin:read' } },
    { name: 'bash', sourceInfo: { path: '/Users/x/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts' } },
    { name: 'unused', sourceInfo: { path: '/tmp/other-extension.mjs' } },
  ]), allowlist, ['/Users/x/.pi/agent/npm/node_modules/@jackice/pi-approval-gate/index.ts']);
  assert.throws(() => assertToolSources(session([
    { name: 'read', sourceInfo: { path: '/tmp/other-extension.mjs' } },
  ]), allowlist, []), /unexpected source/);
});
