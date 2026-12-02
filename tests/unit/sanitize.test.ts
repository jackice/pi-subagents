import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeText, singleLine, wrapText } from '../../src/ui/format.ts';

test('sanitizes terminal controls and bidi before wrapping', () => {
  const raw = 'safe\u001b[31mred\u001b[0m\u001b]52;c;base64\u0007\u001b]8;;http://x\u001b\\link\u001b]8;;\u001b\\\u202ehidden\u202c';
  assert.equal(sanitizeText(raw), 'saferedlinkhidden');
  assert.deepEqual(wrapText(raw, 9), ['saferedli', 'nkhidden']);
});

test('single-line fields fold newlines and tabs', () => {
  assert.equal(singleLine('a\nb\r\tc'), 'a b c');
});
