import path from 'node:path';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { currentAttemptScope, isVisibleAttempt, type AttemptScope } from '../../src/integration/attempt-access.ts';
import { captureObservationIdentity, observationState, type ObservationIdentity } from '../../src/integration/observation-scope.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import { formatAttemptDetail } from '../../src/ui/detail.ts';
import { displayWidth, pad, sanitizeText, singleLine, truncate } from '../../src/ui/format.ts';

const TERMINAL: Record<string, true> = { succeeded: true, failed: true, cancelled: true, interrupted: true };
let observationGeneration = 1;

interface ProbeTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

interface ProbeComponent {
  render(width: number): readonly string[];
  invalidate(): void;
  handleInput?(data: string): void;
  dispose?(): void;
}

function attemptKey(run: AgentRun): string {
  return `${run.runId}\0${run.attemptId}`;
}

function stateIcon(state: string): string {
  if (state === 'succeeded') return '✓';
  if (state === 'failed') return '✗';
  if (state === 'cancelled' || state === 'interrupted') return '!';
  return '·';
}

function order(left: AgentRun, right: AgentRun): number {
  const leftAt = left.endedAt ?? left.queuedAt;
  const rightAt = right.endedAt ?? right.queuedAt;
  return rightAt - leftAt || left.runId.localeCompare(right.runId) || left.attemptId.localeCompare(right.attemptId);
}

function historyRows(agentDir: string, scope: AttemptScope | undefined): { rows: AgentRun[]; corrupt: number } {
  const snapshot = new RunStore(agentDir).readonlySnapshot((attempt) => isVisibleAttempt(attempt, scope));
  return {
    rows: snapshot.attempts.filter((attempt) => TERMINAL[attempt.state] === true).sort(order),
    corrupt: snapshot.corrupt.length,
  };
}

function frame(title: string, body: readonly string[], footer: string, width: number, height: number): string[] {
  const inner = Math.max(0, width - 2);
  const budget = Math.max(0, Math.min(height, Math.floor((height || 30) * 0.9)));
  if (budget === 0) return [];
  const topText = `─ ${truncate(title, Math.max(1, inner - 1))} `;
  const top = truncate(`╭${topText}${'─'.repeat(Math.max(0, inner - displayWidth(topText)))}╮`, width);
  const bottom = `╰${'─'.repeat(inner)}╯`;
  const bodyRows = Math.max(0, budget - 3);
  const visible = body.slice(0, bodyRows);
  const footerText = truncate(` ${footer} `, Math.max(1, inner));
  return [
    top,
    ...visible.map((line) => `│${pad(truncate(line, inner), inner)}│`),
    `│${pad(truncate(footerText, inner), inner)}│`,
    bottom,
  ].slice(0, budget);
}

async function openProbe(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.hasUI) return;
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? path.join(process.env.HOME ?? '.', '.pi', 'agent');
  const scope = currentAttemptScope(ctx.sessionManager);
  const generation = observationGeneration;
  const identity: ObservationIdentity | undefined = captureObservationIdentity(ctx.sessionManager, generation);
  let snapshot = historyRows(agentDir, scope);
  let selectedKey = snapshot.rows[0] === undefined ? undefined : attemptKey(snapshot.rows[0]);
  let page: 'history' | 'overview' = 'history';
  let scroll = 0;
  let closed = false;

  await ctx.ui.custom((tui: ProbeTui, _theme: unknown, _keybindings: unknown, done: (value: unknown) => void): ProbeComponent => {
    const close = () => {
      if (closed) return;
      closed = true;
      done('closed');
    };
    const selected = (): AgentRun | undefined => {
      const exact = snapshot.rows.findIndex((run) => attemptKey(run) === selectedKey);
      return exact < 0 ? undefined : snapshot.rows[exact];
    };
    return {
      render: (width: number): readonly string[] => {
        const height = tui.terminal?.rows ?? 30;
        if (identity === undefined || observationState(identity, ctx.sessionManager, generation) === 'invalidated') {
          return frame('Subagents / H0', ['Run unavailable: session branch changed.'], 'Esc close · H0_PROBE_READY', width, height);
        }
        const run = selected();
        if (page === 'overview' && run !== undefined) {
          const inner = Math.max(1, width - 2);
          const lines = formatAttemptDetail(run, inner);
          const bodyRows = Math.max(0, Math.floor(height * 0.9) - 3);
          const visible = lines.slice(scroll, scroll + bodyRows);
          return frame(`Subagents / Overview · ${run.agentId} · ${run.state}`, visible,
            '↑↓ scroll · Esc back · H0_PROBE_READY', width, height);
        }
        const body = snapshot.rows.length === 0
          ? ['No terminal attempts.']
          : snapshot.rows.map((attempt) => {
            const marker = attemptKey(attempt) === selectedKey ? '>' : ' ';
            const at = new Date(attempt.endedAt ?? attempt.queuedAt);
            const time = `${at.getHours().toString().padStart(2, '0')}:${at.getMinutes().toString().padStart(2, '0')}`;
            return `${marker} ${stateIcon(attempt.state)} ${attempt.agentId}  ${time}  ${singleLine(sanitizeText(attempt.task))}`;
          });
        const corrupt = snapshot.corrupt === 0 ? '' : ` · ${snapshot.corrupt} unavailable`;
        return frame(`Subagents / History · ${snapshot.rows.length} attempts${corrupt}`, body,
          '↑↓ select · Enter overview · r refresh · Esc close · H0_PROBE_READY', width, height);
      },
      invalidate: () => {},
      handleInput: (data: string): void => {
        if (closed) return;
        if (data === '\x1b' || data === 'escape') {
          if (page === 'overview') {
            page = 'history';
            scroll = 0;
            return;
          }
          close();
          return;
        }
        if (data === 'q' && page === 'history') {
          close();
          return;
        }
        if (data === '\r' || data === '\n') {
          if (page === 'history' && selected() !== undefined) {
            page = 'overview';
            scroll = 0;
          }
          return;
        }
        if (data === 'r' && page === 'history') {
          snapshot = historyRows(agentDir, scope);
          return;
        }
        const delta = data === '\x1b[A' || data === 'k' ? -1 : data === '\x1b[B' || data === 'j' ? 1 : 0;
        if (delta === 0) return;
        if (page === 'overview') {
          scroll = Math.max(0, scroll + delta);
          return;
        }
        const index = snapshot.rows.findIndex((run) => attemptKey(run) === selectedKey);
        const next = Math.max(0, Math.min(snapshot.rows.length - 1, (index < 0 ? 0 : index) + delta));
        const target = snapshot.rows[next];
        if (target !== undefined) selectedKey = attemptKey(target);
      },
      dispose: () => {
        closed = true;
      },
    };
  }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '100%' } });
}

export default function h0ObservabilityProbe(pi: ExtensionAPI): void {
  pi.on('session_tree', () => {
    observationGeneration += 1;
  });
  pi.registerCommand('h0-subagents', {
    description: 'H0 只读观察竖切探针',
    handler: async (_args, ctx) => {
      await openProbe(pi, ctx);
    },
  });
}
