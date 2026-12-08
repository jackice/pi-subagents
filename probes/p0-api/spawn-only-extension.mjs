import { writeFile } from 'node:fs/promises';
const PREFIX = 'jackice:subagents:v2:';
export default function spawnOnly(pi) {
  pi.on('session_start', async () => {
    const hello = await new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:spawn-only-hello`, resolve);
      pi.events.emit(`${PREFIX}request`, { v: 2, callId: 'spawn-only-hello', method: 'hello', params: {} });
    });
    if (hello?.ok !== true) throw new Error('hello failed');
    const spawned = await new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:spawn-only-spawn`, resolve);
      pi.events.emit(`${PREFIX}request`, { v: 2, callId: 'spawn-only-spawn', method: 'spawn', params: { agent: process.env.P0_SPAWN_AGENT, task: 'new host reattach probe', mode: 'background' }, epoch: hello.epoch });
    });
    await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, spawned }, null, 2));
  });
}
