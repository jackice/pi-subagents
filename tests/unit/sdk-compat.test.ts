import assert from 'node:assert/strict';
import test from 'node:test';
import { sdkCheckSchema, sdkExtensionContext, sdkInMemorySettings, sdkSessionMessages } from '../../src/runtime/sdk-compat.ts';

test('[P2-1] sdkSessionMessages returns the message list and tolerates malformed state', () => {
  const messages = [{ role: 'user', content: [] }];
  assert.deepEqual(sdkSessionMessages({ messages }), messages);
  assert.deepEqual(sdkSessionMessages({}), []);
  assert.deepEqual(sdkSessionMessages({ messages: 'not-an-array' }), []);
  assert.deepEqual(sdkSessionMessages(null), []);
  assert.deepEqual(sdkSessionMessages(undefined), []);
});

test('[P2-1] sdkInMemorySettings exposes runtime settings to the SDK', () => {
  const manager = sdkInMemorySettings({ theme: 'dark' });
  assert.equal(manager.getSettings().theme, 'dark');
});

test('[P2-1] sdkCheckSchema validates structured output values', () => {
  const schema = { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'] };
  assert.equal(sdkCheckSchema(schema, { verdict: 'pass' }), true);
  assert.equal(sdkCheckSchema(schema, { verdict: 42 }), false);
  assert.equal(sdkCheckSchema(schema, null), false);
  assert.equal(sdkCheckSchema(schema, {}), false);
});

test('[P2-1] sdkExtensionContext preserves the minimal detached context contract', () => {
  const ctx = sdkExtensionContext({
    model: { provider: 'p', id: 'm' },
    modelRegistry: {},
    thinkingLevel: 'off',
    cwd: '/tmp',
    isProjectTrusted: () => false,
  });
  assert.equal(ctx.cwd, '/tmp');
  assert.equal(ctx.isProjectTrusted(), false);
  assert.equal((ctx.model as { id?: string }).id, 'm');
});
