import { OutputBlock, ToolCard, type ToolStatus, type UiTheme } from '@jackice/pi-ui';
import type { TranscriptEntry } from '../observation/attempt-transcript.ts';

export interface TranscriptToolViewOptions {
  readonly entry: Extract<TranscriptEntry, { kind: 'tool' }>;
  readonly expanded: boolean;
  readonly focused?: boolean;
  readonly theme: UiTheme;
  readonly width: number;
}

const TOOL_STATUS: Record<Extract<TranscriptEntry, { kind: 'tool' }>['status'], ToolStatus> = {
  running: 'running',
  complete: 'success',
  error: 'error',
  unknown: 'unknown',
};

const STATUS_LABEL: Record<Extract<TranscriptEntry, { kind: 'tool' }>['status'], string> = {
  running: 'running',
  complete: 'complete',
  error: 'error',
  unknown: 'unknown',
};

/**
 * 单个 Transcript 工具卡：正文先由 OutputBlock 按真实内宽折行，
 * 再交给公共 ToolCard 绘制边框；不重新读取当前文件，也不推断 exit code/diff。
 */
export function renderTranscriptTool(options: TranscriptToolViewOptions): string[] {
  const width = Math.max(1, Math.floor(options.width));
  const inner = Math.max(1, width - 4);
  const { entry, expanded, theme } = options;
  const sections: Array<{ title?: string; rows: readonly string[] }> = [];
  if (entry.args !== undefined && entry.args.length > 0) {
    sections.push({
      title: 'Input',
      rows: new OutputBlock(theme, {
        rows: entry.args.split('\n'),
        ansi: false,
        preview: expanded
          ? { direction: 'head', maxVisualRows: Number.MAX_SAFE_INTEGER, expanded: true }
          : { direction: 'head', maxVisualRows: 3, expanded: false },
      }).render(inner),
    });
  }
  const outputRows = entry.result === undefined
    ? [entry.status === 'running' ? 'running; no output recorded yet' : 'result unavailable in this transcript']
    : new OutputBlock(theme, {
      rows: entry.result.split('\n'),
      ansi: false,
      preview: expanded
        ? { direction: 'head', maxVisualRows: Number.MAX_SAFE_INTEGER, expanded: true }
        : { direction: 'head', maxVisualRows: 8, expanded: false },
    }).render(inner);
  sections.push({ title: 'Output', rows: outputRows });
  if (expanded && entry.toolCallId !== undefined) sections.push({ title: 'Tool call', rows: [entry.toolCallId] });
  const card = new ToolCard(theme, {
    title: entry.name,
    status: TOOL_STATUS[entry.status],
    meta: [STATUS_LABEL[entry.status]],
    sections,
    ...(options.focused === true ? { frame: { borderTone: 'accent' as const } } : {}),
  });
  return [...card.render(width)];
}
