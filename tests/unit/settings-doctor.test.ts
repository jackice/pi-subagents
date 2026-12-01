import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSettingsDoctor } from '../../src/integration/settings-doctor.ts';

test('formats effective agents and warnings', () => {
  const text = formatSettingsDoctor({
    agentDir: '/agent',
    cwd: '/work',
    projectTrusted: false,
    files: [],
    globalKeys: [],
    agents: [{ id: 'worker', sourcePath: '/agent/worker.md', model: 'p/m', tools: ['read'], requiredSkills: ['brainstorming'], optionalSkills: [], context: { inheritProjectContext: true, inheritGlobalContext: false, inheritSkills: false } }],
    overrides: [{ agent: 'worker', keys: ['model'] }],
    warnings: ['worker: unmapped old fields: permissions'],
  });
  assert.match(text, /agents: 1/);
  assert.match(text, /worker model=p\/m/);
  assert.match(text, /required=brainstorming/);
  assert.match(text, /permissions/);
});
