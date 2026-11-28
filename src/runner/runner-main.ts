import { runSessionRunner } from './session-runner.ts';

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('usage: runner-main.ts <manifest.json>');
  process.exit(2);
}

await runSessionRunner(manifestPath);
