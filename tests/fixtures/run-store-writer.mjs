import { RunStore } from '../../src/storage/run-store.ts';

const [agentDir, prefix, count] = process.argv.slice(2);
const store = new RunStore(agentDir);
for (let index = 0; index < Number(count); index += 1) {
  store.save({
    runId: `${prefix}-${index}`,
    attemptId: 'attempt-1',
    agentId: 'worker',
    task: 'task',
    mode: 'foreground',
    state: 'succeeded',
    cwd: '/tmp',
    queuedAt: 1000 + index,
    endedAt: 2000 + index,
    usage: { completeness: 'complete' },
    cleanup: 'confirmed',
    revision: 3,
  });
}
