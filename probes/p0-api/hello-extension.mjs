import { writeFile } from 'node:fs/promises';
const PREFIX = 'jackice:subagents:v2:';
export default function helloExtension(pi) {
  pi.on('session_start', async () => {
    const hello = await new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:hello-cleanup`, resolve);
      pi.events.emit(`${PREFIX}request`, { v: 2, callId: 'hello-cleanup', method: 'hello', params: {} });
    });
    await writeFile(process.env.P0_RESULT, JSON.stringify({ hello }, null, 2));
  });
}
