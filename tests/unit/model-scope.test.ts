import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveModelForDetached } from '../../src/runtime/sdk-backend.ts';

const agent = {
  optionalSkills: [],
  id: 'worker', description: 'x', instructions: 'x', tools: ['read'], skills: [],
  context: { inheritProjectContext: true, inheritGlobalContext: false, inheritSkills: false },
  sourcePath: '/agent.md',
};

test('rejects parent models outside modelScope', () => {
  const ctx = { model: { provider: 'p', id: 'm' }, modelRegistry: { find: () => undefined } } as never;
  assert.throws(() => resolveModelForDetached(ctx, { ...agent, model: 'inherit', allowedModels: ['p/other'] }), /outside the configured scope/);
  assert.doesNotThrow(() => resolveModelForDetached(ctx, { ...agent, model: 'inherit', allowedModels: ['p/m'] }));
});
