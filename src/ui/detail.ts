import type { AgentRun } from '../runtime/subagent-service.ts';
import { displayWidth, graphemePreview, sanitizeText, singleLine, truncate, wrapLines, wrapText } from './format.ts';
import { formatElapsed, formatUsage, isMissingExecution, statePresentation } from './projection.ts';

export const DETAIL_PREVIEW_GRAPHEMES = 2000;

export interface AttemptDetailContext {
  delegationId?: string;
  itemIndex?: number;
  name?: string;
}

function reviewLine(run: AgentRun): string {
  if (run.verdict !== undefined && run.genericSchema !== true) return run.verdict.toUpperCase();
  if (run.structured !== undefined) return 'unverified (structured result has no valid verdict)';
  return 'unverified';
}

function elapsedOf(run: AgentRun, now: number): number | undefined {
  if (run.startedAt === undefined) return undefined;
  const presentation = statePresentation(run.state);
  const end = presentation.terminal ? run.endedAt : run.availability === 'unknown' ? undefined : now;
  return end === undefined ? undefined : Math.max(0, end - run.startedAt);
}

function sectionRule(label: string, width: number): string {
  const text = ` ${label} `;
  if (displayWidth(text) >= width) return truncate(label, width);
  const fill = width - displayWidth(text);
  const left = Math.floor(fill / 2);
  return `${'─'.repeat(left)}${text}${'─'.repeat(fill - left)}`;
}

function pushWrapped(target: string[], text: string, width: number): void {
  const lines = sanitizeText(text).split('\n');
  for (const line of lines) {
    if (line.length === 0) { target.push(''); continue; }
    target.push(...wrapText(line, Math.max(1, width)));
  }
}

/**
 * 业务详情：Task / Execution / Result / Details。
 * 未知数据显式标 `—`；结果按 grapheme 预算截断并给出精确 attempt 命令。
 */
export function formatAttemptDetail(run: AgentRun, width: number, context: AttemptDetailContext = {}, now = Date.now()): string[] {
  const limit = Math.max(1, width);
  const presentation = statePresentation(run.state, run.availability);
  const missing = isMissingExecution(run.availability, run.error, run.startedAt);
  const lines: string[] = [];
  lines.push(truncate(`${run.agentId} · ${presentation.icon} ${missing ? 'unavailable' : presentation.label}`, limit));
  lines.push('Task');
  pushWrapped(lines, run.task.length === 0 ? '—' : run.task, limit);
  lines.push('');
  lines.push('Execution');
  const elapsed = elapsedOf(run, now);
  const execution = [
    run.mode,
    `elapsed ${formatElapsed(elapsed)}`,
    `last tool: ${run.lastTool === undefined ? '—' : singleLine(run.lastTool)}`,
  ];
  lines.push(truncate(execution.join(' · '), limit));
  lines.push(truncate(`Usage: ${formatUsage(run.usage)}`, limit));
  lines.push(truncate(`Cleanup: ${run.cleanup} · Review: ${reviewLine(run)}`, limit));
  lines.push('');
  lines.push(sectionRule('Result', limit));
  const output = run.output === undefined ? undefined : graphemePreview(sanitizeText(run.output), DETAIL_PREVIEW_GRAPHEMES);
  if (run.error !== undefined) {
    lines.push('Error:');
    pushWrapped(lines, run.error, limit);
  }
  if (output !== undefined && output.text.length > 0) {
    if (run.error !== undefined) lines.push('Output:');
    pushWrapped(lines, output.text, limit);
    if (output.truncated) lines.push(truncate(`… truncated — use /subagents inspect ${run.runId} --attempt ${run.attemptId}`, limit));
  } else if (run.structured !== undefined) {
    const json = graphemePreview(sanitizeText(JSON.stringify(run.structured)), DETAIL_PREVIEW_GRAPHEMES);
    lines.push('Structured result:');
    pushWrapped(lines, json.text, limit);
    if (json.truncated) lines.push(truncate(`… truncated — use /subagents inspect ${run.runId} --attempt ${run.attemptId}`, limit));
  } else if (run.error === undefined) {
    lines.push('—');
  }
  lines.push(sectionRule('Details', limit));
  lines.push(truncate(`runId: ${run.runId}`, limit));
  lines.push(truncate(`attemptId: ${run.attemptId}`, limit));
  if (context.delegationId !== undefined) lines.push(truncate(`delegationId: ${context.delegationId}`, limit));
  if (context.itemIndex !== undefined) lines.push(truncate(`item index: ${context.itemIndex}`, limit));
  if (context.name !== undefined) lines.push(truncate(`name: ${context.name}`, limit));
  lines.push(truncate(`cwd: ${run.cwd}`, limit));
  lines.push(truncate(`tools: ${run.tools.length === 0 ? '—' : run.tools.join(', ')}`, limit));
  const sessionPath = run.sessionPath ?? run.observation?.sessionPath;
  if (sessionPath === undefined) lines.push(truncate('sessionPath: —', limit));
  else lines.push(truncate(`sessionPath: ${sessionPath}${run.sessionPath === undefined ? ' (observing)' : ''}`, limit));
  if (run.reusedFrom !== undefined) lines.push(truncate(`reusedFrom: ${run.reusedFrom.runId ?? '—'}/${run.reusedFrom.attemptId}`, limit));
  if (run.availability !== undefined) lines.push(truncate(`availability: ${run.availability}`, limit));
  if (run.nodeId !== undefined) lines.push(truncate(`nodeId: ${run.nodeId}`, limit));
  return lines;
}

/** 旧入口：保持运维诊断文本可用，默认按 80 列分区。 */
export function formatRuntimeInspection(run: AgentRun, context: AttemptDetailContext = {}): string[] {
  return formatAttemptDetail(run, 80, context);
}

/** 供调用方复用：整行 wrap，不破坏已有换行。 */
export function detailLines(run: AgentRun, width: number, context: AttemptDetailContext = {}): string[] {
  return wrapLines(formatAttemptDetail(run, width, context), Math.max(1, width));
}
