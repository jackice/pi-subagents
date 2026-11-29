import { appendFileSync } from 'node:fs';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { toolCardLines } from '../../src/ui/tool-card.ts';
import { wrapLines } from '../../src/ui/format.ts';

export default function renderPerfExtension(pi: ExtensionAPI): void {
  pi.registerCommand('render-perf', {
    description: 'Measure component render time inside the real Pi TUI',
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      const log = process.env.PI_RENDER_LOG;
      if (log === undefined) throw new Error('PI_RENDER_LOG is required');
      const run = {
        runId: 'render-perf-run', attemptId: 'attempt', agentId: 'worker', task: 'task', mode: 'background',
        state: 'running', cwd: '/tmp/work', tools: ['read'], queuedAt: 1, startedAt: 1,
        usage: { completeness: 'partial', modelRequests: 1 }, cleanup: 'pending', revision: 1,
        output: Array.from({ length: 100 }, (_, index) => `line ${index} ${'x'.repeat(80)}`).join('\n'),
      };
      await ctx.ui.custom((tui: { requestRender(force?: boolean): void }, _theme: unknown, _keybindings: unknown, done: (value: string) => void) => {
        const timer = setInterval(() => tui.requestRender(), 50);
        timer.unref?.();
        return ({
        render(width: number) {
          const cardStart = performance.now();
          toolCardLines({ details: run }, false);
          const cardMs = performance.now() - cardStart;
          const inspectorStart = performance.now();
          const source = Array.from({ length: 100 }, (_, index) => `runId: line-${index} ${'y'.repeat(100)}`);
          const body = wrapLines(source, Math.max(1, width - 2));
          const inspectorMs = performance.now() - inspectorStart;
          appendFileSync(log, `${JSON.stringify({ width, cardMs, inspectorMs, rows: body.length })}\n`);
          return ['render-perf', '', ...body.slice(0, 20), '', 'Esc close'];
        },
        invalidate() {},
        handleInput(data: string) {
          if (data === '\x1b' || data === 'q') done('closed');
        },
        dispose() { clearInterval(timer); },
      });
      }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '90%' } });
    },
  });
}
