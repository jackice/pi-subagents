import { readFile } from 'node:fs/promises';
import { executeAttempt } from './executor.mjs';

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('usage: runner.mjs <manifest.json>');
  process.exit(2);
}
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
try {
  await executeAttempt(manifest);
  process.exit(0);
} catch (error) {
  console.error(error?.stack ?? String(error));
  process.exit(1);
}
