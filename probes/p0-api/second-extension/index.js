import { writeFile } from 'node:fs/promises';

const PREFIX = 'jackice:subagents:v1:';

export default function secondExtension(pi) {
  pi.on('session_start', async () => {
    const id = 'packed-hello';
    const reply = new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:${id}`, resolve);
    });
    pi.events.emit(`${PREFIX}request`, { v: 1, id, method: 'hello', params: {} });
    const hello = await reply;
    if (hello?.ok !== true) {
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello }, null, 2));
      return;
    }
    const listId = 'packed-list';
    const listReply = new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:${listId}`, resolve);
    });
    pi.events.emit(`${PREFIX}request`, {
      v: 1, id: listId, method: 'listAgents', params: {}, epoch: hello.epoch,
    });
    const list = await listReply;
    const overId = 'packed-oversize';
    const overReply = new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:${overId}`, resolve);
    });
    pi.events.emit(`${PREFIX}request`, {
      v: 1, id: overId, method: 'listAgents', params: { blob: 'x'.repeat(140 * 1024) }, epoch: hello.epoch,
    });
    const oversize = await overReply;
    await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize }, null, 2));
  });
}
