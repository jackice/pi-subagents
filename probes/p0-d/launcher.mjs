import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const manifest = JSON.parse(await readFile(process.argv[2], 'utf8'));
const child = spawn(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'runner-sleeper.mjs'), process.argv[2]], {
  detached: true,
  stdio: 'ignore',
});
child.unref();
await writeFile(path.join(manifest.dir, 'launcher.json'), JSON.stringify({ launcherPid: process.pid, runnerPid: child.pid }), 'utf8');
setInterval(() => {}, 1000);
