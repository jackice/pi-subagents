// P0-03 probe extension: Pi executable starts the clean packed executor after
// its own agent settles, avoiding session_start lock re-entry.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { executeAttempt } from 'p0-c-probe/executor.mjs';

export default function (pi) {
  let started = false;
  pi.on('agent_end', () => {
    if (started) return;
    started = true;
    setTimeout(async () => {
      try {
        const manifest = JSON.parse(process.env.P0C_MANIFEST);
        const mode = process.env.P0C_MODE;
        if (mode === 'foreground') {
          await executeAttempt(manifest);
        } else {
          const manifestPath = `${manifest.resultPath}.manifest.json`;
          await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
          const runner = path.join(process.cwd(), 'node_modules', 'p0-c-probe', 'runner.mjs');
          await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [runner, manifestPath], { cwd: process.cwd(), stdio: 'inherit' });
            child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`runner code=${code} signal=${signal}`)));
            child.on('error', reject);
          });
        }
        const result = JSON.parse(await readFile(manifest.resultPath, 'utf8'));
        await writeFile(`${manifest.resultPath}.pi.json`, JSON.stringify({ mode, pid: process.pid, result }, null, 2), 'utf8');
        process.exit(0);
      } catch (error) {
        console.error(error?.stack ?? String(error));
        process.exit(1);
      }
    }, 0);
  });
}
