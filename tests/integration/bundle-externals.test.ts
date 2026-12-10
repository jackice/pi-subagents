import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/** 发布产物的外部 import 必须逐项审查；新增宿主导入不能靠放宽白名单静默通过。 */
const REVIEWED_EXTERNALS: Record<string, readonly string[]> = {
  'index.js': ['@earendil-works/pi-coding-agent', 'typebox', 'typebox/value', '@jackice/pi-ui'],
  'detached-runner.js': ['@earendil-works/pi-coding-agent', 'typebox/value'],
  'detached-bootstrap.js': [],
};

function bareImports(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const found = new Set<string>();
  for (const match of source.matchAll(/\bfrom\s*["']([^"']+)["']/gu)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier.startsWith('file:')) continue;
    found.add(specifier);
  }
  return [...found].sort();
}

for (const [file, expected] of Object.entries(REVIEWED_EXTERNALS)) {
  const full = path.resolve('bundle', file);
  test(`bundle ${file} only imports reviewed host externals`, { skip: existsSync(full) ? false : 'bundle not built' }, () => {
    assert.deepEqual(bareImports(full), [...expected].sort());
  });
}
