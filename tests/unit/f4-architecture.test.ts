import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('[F4] production Hub entry does not use the legacy dashboard renderer', () => {
  const index = readFileSync('index.ts', 'utf8');
  const hub = readFileSync('src/ui/hub.ts', 'utf8');
  assert.doesNotMatch(index, /showDashboard/u);
  assert.doesNotMatch(hub, /showDashboard/u);
  assert.match(hub, /SplitPane/u);
  assert.match(hub, /agentDetailLines/u);
  assert.equal(existsSync('src/ui/dashboard.ts'), false, 'legacy renderer file must be removed');
});
