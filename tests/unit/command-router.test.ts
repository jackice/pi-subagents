import assert from 'node:assert/strict';
import test from 'node:test';
import { routeSubagentsCommand, subagentsHelpLines } from '../../src/integration/command-router.ts';

test('[H2] bare/dashboard 进入 Runs，status 保留只读状态命令', () => {
  assert.deepEqual(routeSubagentsCommand(''), { kind: 'runs' });
  assert.deepEqual(routeSubagentsCommand('dashboard'), { kind: 'runs' });
  assert.deepEqual(routeSubagentsCommand('status'), { kind: 'command', name: 'status', args: '' });
});

test('[H2] list 进入 Agents，history/inspect 保留原始参数', () => {
  assert.deepEqual(routeSubagentsCommand('list'), { kind: 'agents' });
  assert.deepEqual(routeSubagentsCommand('history 5 10'), { kind: 'command', name: 'history', args: '5 10' });
  assert.deepEqual(routeSubagentsCommand('inspect run-a --attempt attempt-a'), {
    kind: 'command', name: 'inspect', args: 'run-a --attempt attempt-a',
  });
});

test('[H2] 未知命令不落入 reconcile，且零副作用', () => {
  const route = routeSubagentsCommand('definitely-unknown --force');
  assert.equal(route.kind, 'unknown');
  if (route.kind === 'unknown') assert.match(route.message, /Unknown subagents command/u);
  assert.equal(routeSubagentsCommand('reconcile --help').kind, 'help');
});

test('[H2] list/status/dashboard 的多余参数明确拒绝', () => {
  for (const raw of ['list extra', 'status extra', 'dashboard extra']) {
    const route = routeSubagentsCommand(raw);
    assert.equal(route.kind, 'usage', raw);
  }
});

test('[H2] 控制命令保留自由文本，不被 router 拆分', () => {
  assert.deepEqual(routeSubagentsCommand('steer run-a fix the failing test'), {
    kind: 'command', name: 'steer', args: 'run-a fix the failing test',
  });
  assert.deepEqual(routeSubagentsCommand('resume run-a continue work'), {
    kind: 'command', name: 'resume', args: 'run-a continue work',
  });
});

test('[H2] help 从 descriptor 派生并覆盖全部现有命令', () => {
  const help = subagentsHelpLines().join('\n');
  for (const name of ['/subagents', '/subagents list', '/subagents history', '/subagents inspect', '/subagents cancel',
    '/subagents steer', '/subagents resume', '/subagents confirm', '/subagents doctor', '/subagents cleanup',
    '/subagents reconcile', '/subagents sdd status']) {
    assert.ok(help.includes(name), name);
  }
  assert.equal(help.includes('/subagents transcript'), false);
  assert.equal(routeSubagentsCommand('help').kind, 'help');
  assert.equal(routeSubagentsCommand('--help').kind, 'help');
  assert.equal(routeSubagentsCommand('list --help').kind, 'help');
});
