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
    async function call(id, method, params) {
      const reply = new Promise((resolve) => {
        pi.events.on(`${PREFIX}reply:${id}`, resolve);
      });
      pi.events.emit(`${PREFIX}request`, { v: 1, id, method, params, epoch: hello.epoch });
      return reply;
    }
    const missing = {
      wait: await call('packed-wait-missing', 'wait', { runId: 'missing' }),
      resume: await call('packed-resume-missing', 'resume', { runId: 'missing', task: 'x' }),
      followUp: await call('packed-follow-missing', 'followUp', { runId: 'missing', task: 'x' }),
      reattach: await call('packed-reattach-missing', 'reattach', { runId: 'missing' }),
    };
    await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, missing }, null, 2));
  });
}
