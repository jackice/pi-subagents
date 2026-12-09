import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { showDashboard } from '../../src/ui/dashboard.ts';

const run = {
  runId: 'fixture-run', attemptId: 'a1', agentId: 'worker', task: 'fixture task', mode: 'background' as const,
  state: 'running' as const, cwd: '/tmp', tools: ['read'], queuedAt: Date.now() - 5000, startedAt: Date.now() - 5000,
  usage: { completeness: 'unknown' as const }, cleanup: 'pending' as const, revision: 1,
};

export default function fixtureExtension(pi: ExtensionAPI): void {
  pi.registerCommand('fixture-dashboard', {
    description: 'Open the subagent dashboard with a fake run',
    handler: async (_args, ctx) => {
      await showDashboard(ctx.ui as never, 'Subagents dashboard', () => [run], {
        scopeToken: () => 'fixture-scope',
        onCancel: async () => ({ state: 'accepted' }),
        onSteer: async () => ({ state: 'accepted' }),
      });
    },
  });
}
