import { writeFile } from 'node:fs/promises';

const PREFIX = 'jackice:subagents:v2:';

export default function secondExtension(pi) {
  pi.on('session_start', async () => {
    const id = 'packed-hello';
    const reply = new Promise((resolve) => {
      pi.events.on(`${PREFIX}reply:${id}`, resolve);
    });
    pi.events.emit(`${PREFIX}request`, { v: 2, callId: id, method: 'hello', params: {} });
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
    async function call(id, method, params, requestEpoch = hello.epoch) {
      const reply = new Promise((resolve) => {
        pi.events.on(`${PREFIX}reply:${id}`, resolve);
      });
      pi.events.emit(`${PREFIX}request`, { v: 2, callId: id, method, params, ...(requestEpoch === undefined ? {} : { epoch: requestEpoch }) });
      return reply;
    }
    if (process.env.P0_DUP_TEST) {
      const params = { agent: process.env.P0_SPAWN_AGENT, task: 'duplicate request probe', mode: 'background' };
      const first = await call('packed-duplicate', 'spawn', params);
      const second = await call('packed-duplicate', 'spawn', params);
      const listed = await call('packed-duplicate-list', 'list', {});
      const cancelled = first?.ok === true ? await call('packed-duplicate-cancel', 'cancel', { runId: first.result.runId }) : null;
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, first, second, listed, cancelled }, null, 2));
      return;
    }
    if (process.env.P0_RESUME_TEST) {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const spawned = await call('packed-resume-spawn', 'spawn', { agent: process.env.P0_SPAWN_AGENT, task: 'slow resume probe', mode: 'background' });
      let state = spawned?.result?.state;
      for (let index = 0; spawned?.ok === true && index < 100; index++) {
        const inspected = await call(`packed-resume-inspect-${index}`, 'inspect', { runId: spawned.result.runId });
        state = inspected?.result?.state;
        if (state === 'running') break;
        await sleep(50);
      }
      await sleep(1200);
      const cancelled = await call('packed-resume-cancel', 'cancel', { runId: spawned.result.runId });
      const cancelledWait = await call('packed-resume-cancel-wait', 'wait', { runId: spawned.result.runId });
      const resumed = await call('packed-resume', 'resume', { runId: spawned.result.runId, task: 'resume after cancel' });
      const resumedWait = resumed?.ok === true ? await call('packed-resume-wait', 'wait', { runId: resumed.result.runId }) : null;
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, spawned, state, cancelled, cancelledWait, resumed, resumedWait }, null, 2));
      return;
    }
    if (process.env.P0_REATTACH_TEST) {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const spawned = await call('packed-reattach-spawn', 'spawn', { agent: process.env.P0_SPAWN_AGENT, task: 'slow reattach probe', mode: 'background' });
      let state = spawned?.result?.state;
      for (let index = 0; spawned?.ok === true && index < 100; index++) {
        const inspected = await call(`packed-reattach-inspect-${index}`, 'inspect', { runId: spawned.result.runId });
        state = inspected?.result?.state;
        if (state === 'running') break;
        await sleep(50);
      }
      await sleep(1200);
      const reattached = await call('packed-reattach', 'reattach', { runId: spawned.result.runId });
      const cancelled = await call('packed-reattach-cancel', 'cancel', { runId: spawned.result.runId });
      const cancelledWait = await call('packed-reattach-wait', 'wait', { runId: spawned.result.runId });
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, spawned, state, reattached, cancelled, cancelledWait }, null, 2));
      return;
    }
    if (process.env.P0_REATTACH_RUN_ID) {
      const reattached = await call('packed-reattach-run', 'reattach', { runId: process.env.P0_REATTACH_RUN_ID });
      const cancelled = await call('packed-reattach-run-cancel', 'cancel', { runId: process.env.P0_REATTACH_RUN_ID });
      const cancelledWait = await call('packed-reattach-run-wait', 'wait', { runId: process.env.P0_REATTACH_RUN_ID });
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, reattached, cancelled, cancelledWait }, null, 2));
      return;
    }
    if (process.env.P0_OLD_EPOCH_TEST) {
      const stale = await call('packed-old-epoch-spawn', 'spawn', { agent: process.env.P0_SPAWN_AGENT, task: 'old epoch' }, 'stale-epoch');
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, stale }, null, 2));
      return;
    }
    if (process.env.P0_MANY_TEST) {
      const { appendFile } = await import('node:fs/promises');
      const log = async (name, value) => { if (process.env.P0_STAGES) await appendFile(process.env.P0_STAGES, JSON.stringify({ name, value, at: Date.now() }) + '\n'); };
      await log('many-start');
      const many = await call('packed-many', 'spawnMany', { mode: 'background', tasks: [{ agent: process.env.P0_SPAWN_AGENT, task: 'many one' }, { agent: process.env.P0_SPAWN_AGENT, task: 'many two' }] });
      await log('many-reply', many);
      const waits = many?.ok === true ? await Promise.all(many.result.map((run) => call(`packed-many-wait-${run.runId}`, 'wait', { runId: run.runId }))) : [];
      await log('many-waits', waits);
      const source = waits.find((entry) => entry?.ok === true)?.result;
      await log('reuse-start', source?.runId);
      const reused = source === undefined ? null : await call('packed-reuse', 'reuse', { runId: source.runId });
      await log('reuse-reply', reused);
      const reusedWait = reused?.ok === true ? await call('packed-reuse-wait', 'wait', { runId: reused.result.runId }) : null;
      await log('reuse-wait', reusedWait);
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, many, waits, reused, reusedWait }, null, 2));
      return;
    }
    if (process.env.P0_STEER_TEST) {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const spawned = await call('packed-steer-spawn', 'spawn', { agent: process.env.P0_SPAWN_AGENT, task: 'steer probe', mode: 'background' });
      let state = spawned?.result?.state;
      for (let index = 0; spawned?.ok === true && index < 100; index++) {
        const inspected = await call(`packed-steer-inspect-${index}`, 'inspect', { runId: spawned.result.runId });
        state = inspected?.result?.state;
        if (state === 'running') break;
        await sleep(50);
      }
      const steered = await call('packed-steer', 'steer', { runId: spawned.result.runId, message: 'packed steer' });
      const waited = await call('packed-steer-wait', 'wait', { runId: spawned.result.runId });
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, spawned, state, steered, waited }, null, 2));
      return;
    }
    if (process.env.P0_SPAWN_AGENT) {
      const spawnId = 'packed-spawn';
      const spawnReply = new Promise((resolve) => {
        pi.events.on(`${PREFIX}reply:${spawnId}`, resolve);
      });
      pi.events.emit(`${PREFIX}request`, {
        v: 1, id: spawnId, method: 'spawn', params: { agent: process.env.P0_SPAWN_AGENT, task: process.env.P0_SPAWN_TASK ?? 'run facade probe', mode: 'background' }, epoch: hello.epoch,
      });
      const spawned = await spawnReply;
      let waited = null;
      if (spawned?.ok === true) {
        const waitId = 'packed-wait';
        const waitReply = new Promise((resolve) => {
          pi.events.on(`${PREFIX}reply:${waitId}`, resolve);
        });
        pi.events.emit(`${PREFIX}request`, { v: 2, callId: waitId, method: 'wait', params: { runId: spawned.result.runId }, epoch: hello.epoch });
        waited = await waitReply;
      }
      let followed = null;
      let followedWait = null;
      if (waited?.ok === true) {
        const followId = 'packed-follow';
        const followReply = new Promise((resolve) => {
          pi.events.on(`${PREFIX}reply:${followId}`, resolve);
        });
        pi.events.emit(`${PREFIX}request`, { v: 2, callId: followId, method: 'followUp', params: { runId: waited.result.runId, task: 'follow up from packed extension' }, epoch: hello.epoch });
        followed = await followReply;
        if (followed?.ok === true) {
          const followWaitId = 'packed-follow-wait';
          const followWaitReply = new Promise((resolve) => {
            pi.events.on(`${PREFIX}reply:${followWaitId}`, resolve);
          });
          pi.events.emit(`${PREFIX}request`, { v: 2, callId: followWaitId, method: 'wait', params: { runId: followed.result.runId }, epoch: hello.epoch });
          followedWait = await followWaitReply;
        }
      }
      await writeFile(process.env.P0_RESULT, JSON.stringify({ hello, list, oversize, spawned, waited, followed, followedWait }, null, 2));
      return;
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
