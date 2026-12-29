import assert from 'node:assert/strict';
import test from 'node:test';
import { createDebouncedRefresh } from '../../src/ui/hub-refresh.ts';

test('[P2-4] debounced refresh runs once per window and can be cancelled', async () => {
  let calls = 0;
  const refresh = createDebouncedRefresh(10, () => { calls += 1; });
  refresh.schedule();
  refresh.schedule();
  refresh.schedule();
  assert.equal(refresh.pending, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(calls, 1);
  assert.equal(refresh.pending, false);

  refresh.schedule();
  refresh.cancel();
  assert.equal(refresh.pending, false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(calls, 1);

  refresh.schedule();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(calls, 2);
});

test('[P2-4] hub re-exports formatDefinition and keeps view helpers in hub-view', async () => {
  const hub = await import('../../src/ui/hub.ts');
  const view = await import('../../src/ui/hub-view.ts');
  assert.equal(typeof hub.formatDefinition, 'function');
  assert.equal(hub.formatDefinition, view.formatDefinition);
  assert.equal(typeof view.compareRuns, 'function');
  assert.equal(typeof view.historyLabel, 'function');
});
