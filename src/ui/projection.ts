import type { Tone, ToolStatus } from '@jackice/pi-ui';
import type { AttemptRef } from '../api/protocol-v2.ts';
import { MISSING_ADMISSION_EXECUTION, type AgentRun, type RunCleanup, type RunMode, type RunState, type RunUsage } from '../runtime/subagent-service.ts';
import type { AdmissionMember, AdmissionRecord } from '../storage/admission-store.ts';
import type { AttemptModelInfo } from '../runtime/model-info.ts';

export type Availability = 'known' | 'unknown';

type MemberIdentity = Pick<AdmissionMember, 'index' | 'name' | 'agentId' | 'task'>;

export interface AgentProgressView {
  readonly ref?: AttemptRef;
  readonly itemIndex: number;
  readonly agentId: string;
  readonly name?: string;
  readonly task: string;
  readonly mode: RunMode;
  readonly state: RunState | 'missing' | 'ambiguous';
  readonly availability: Availability;
  readonly cleanup?: RunCleanup;
  readonly verdict?: 'pass' | 'fail' | 'blocked';
  readonly elapsedMs?: number;
  readonly queueMs?: number;
  readonly usage?: Readonly<RunUsage>;
  readonly modelInfo?: AttemptModelInfo;
  readonly activity?: string;
  readonly error?: string;
  readonly revision?: number;
}

export interface AttemptCounts {
  readonly terminalCount: number;
  readonly successCount: number;
  readonly failedCount: number;
  readonly cancelledCount: number;
  readonly unknownCount: number;
}

export interface DelegationViewModel extends AttemptCounts {
  readonly key: string;
  readonly goal: string;
  readonly mode: RunMode;
  readonly createdAt: number;
  readonly association: 'admission' | 'legacy' | 'unavailable' | 'reuse' | 'ambiguous';
  readonly members: readonly AgentProgressView[];
}

interface StatePresentation {
  readonly label: string;
  readonly icon: string;
  readonly status: ToolStatus;
  readonly active: boolean;
  readonly terminal: boolean;
}

const UNKNOWN: StatePresentation = { label: 'unknown', icon: '!', status: 'unknown', active: false, terminal: false };
const STATES = {
  queued: { label: 'queued', icon: '○', status: 'pending', active: true, terminal: false },
  starting: { label: 'starting', icon: '○', status: 'running', active: true, terminal: false },
  running: { label: 'running', icon: '●', status: 'running', active: true, terminal: false },
  cancelling: { label: 'cancelling', icon: '●', status: 'running', active: true, terminal: false },
  succeeded: { label: 'succeeded', icon: '✓', status: 'success', active: false, terminal: true },
  failed: { label: 'failed', icon: '✗', status: 'error', active: false, terminal: true },
  cancelled: { label: 'cancelled', icon: '–', status: 'unknown', active: false, terminal: true },
  interrupted: { label: 'interrupted', icon: '!', status: 'error', active: false, terminal: true },
  pending: { label: 'pending', icon: '○', status: 'pending', active: false, terminal: false },
  admitted: { label: 'admitted', icon: '○', status: 'unknown', active: false, terminal: false },
  missing: { ...UNKNOWN, label: 'missing' },
  ambiguous: { ...UNKNOWN, label: 'ambiguous' },
  unavailable: { ...UNKNOWN, label: 'unavailable' },
  wait_cancelled: { ...UNKNOWN, label: 'wait_cancelled' },
} satisfies Record<RunState | 'pending' | 'admitted' | 'missing' | 'ambiguous' | 'unavailable' | 'wait_cancelled', StatePresentation>;
const DISCONNECTED: StatePresentation = { ...UNKNOWN, label: 'disconnected' };

export function statePresentation(state: string, availability: Availability = 'known'): StatePresentation {
  const known = Object.hasOwn(STATES, state) ? STATES[state as keyof typeof STATES] : UNKNOWN;
  return known.active && availability === 'unknown' ? DISCONNECTED : known;
}

/** 状态只决定 glyph/状态文字的 tone;业务身份仍使用 text/muted。 */
export type StateTone = 'success' | 'error' | 'accent' | 'warning' | 'muted';

const STATE_TONES: Readonly<Record<string, StateTone>> = {
  succeeded: 'success',
  failed: 'error',
  cancelled: 'muted',
  interrupted: 'warning',
  cancelling: 'warning',
  running: 'accent',
  starting: 'accent',
  queued: 'muted',
  pending: 'muted',
  admitted: 'muted',
  missing: 'muted',
  ambiguous: 'muted',
  unavailable: 'muted',
  wait_cancelled: 'muted',
  unknown: 'muted',
  disconnected: 'warning',
};

export function stateTone(
  state: string,
  availability: Availability = 'known',
  colors?: Readonly<Record<string, StateTone>> | undefined,
): StateTone {
  const unknownActive = availability === 'unknown' && statePresentation(state, availability).active;
  const key = unknownActive ? 'disconnected' : state;
  return colors?.[state] ?? colors?.[key] ?? STATE_TONES[key] ?? 'muted';
}

export function countAttemptStates(members: readonly { state: string; availability: Availability }[]): AttemptCounts {
  let terminalCount = 0;
  let successCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;
  let unknownCount = 0;
  for (const { state, availability } of members) {
    const presentation = statePresentation(state, availability);
    if (presentation.terminal) terminalCount++;
    if (availability === 'unknown' || (presentation.status === 'unknown' && !presentation.terminal && state !== 'admitted')) {
      unknownCount++;
    } else if (state === 'succeeded') successCount++;
    else if (state === 'cancelled') cancelledCount++;
    else if (state === 'failed' || state === 'interrupted') failedCount++;
  }
  return { terminalCount, successCount, failedCount, cancelledCount, unknownCount };
}

const NUMBER = new Intl.NumberFormat('en-US');

export function formatUsage(usage?: Readonly<RunUsage>, partial = false): string {
  const values: string[] = [];
  if (partial || usage?.completeness === 'partial') values.push('partial');
  const input = usage?.input;
  const output = usage?.output;
  if (input !== undefined) values.push(`${NUMBER.format(input)} input`);
  if (output !== undefined) values.push(`${NUMBER.format(output)} output`);
  if (input !== undefined && output !== undefined) values.push(`${NUMBER.format(input + output)} total`);
  if (usage?.modelRequests !== undefined) {
    values.push(`${NUMBER.format(usage.modelRequests)} ${usage.modelRequests === 1 ? 'response' : 'responses'} (observed)`);
  }
  return values.length === 0 ? '—' : values.join(' · ');
}

export function formatElapsed(elapsedMs?: number): string {
  if (elapsedMs === undefined) return '—';
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function isMissingExecution(availability: unknown, error: unknown, startedAt: unknown): boolean {
  return availability === 'unknown' && error === MISSING_ADMISSION_EXECUTION && startedAt === undefined;
}

/** 输入是已授权且已脱离 runtime 的快照；不要把当前 attempt 的数据补入历史视图。 */
export function projectAttempt(run: AgentRun, now: number, member?: MemberIdentity): AgentProgressView {
  const terminal = statePresentation(run.state).terminal;
  const availability = run.availability ?? 'known';
  const end = terminal ? run.endedAt : availability === 'known' ? now : undefined;
  const queueEnd = run.startedAt ?? (terminal || run.state === 'queued' || run.state === 'starting' ? end : undefined);
  const elapsedMs = run.startedAt === undefined || end === undefined ? undefined : Math.max(0, end - run.startedAt);
  return {
    ref: { runId: run.runId, attemptId: run.attemptId },
    itemIndex: member?.index ?? 0,
    agentId: run.agentId,
    ...(member?.name === undefined ? {} : { name: member.name }),
    task: run.task,
    mode: run.mode,
    state: run.state,
    availability,
    cleanup: run.cleanup,
    ...(run.verdict === undefined || run.genericSchema === true ? {} : { verdict: run.verdict }),
    ...(elapsedMs === undefined ? {} : { elapsedMs }),
    ...(queueEnd === undefined ? {} : { queueMs: Math.max(0, queueEnd - run.queuedAt) }),
    usage: { ...run.usage },
    ...(run.modelInfo === undefined ? {} : { modelInfo: run.modelInfo }),
    ...(run.lastTool === undefined ? {} : { activity: run.lastTool }),
    ...(run.error === undefined ? {} : { error: run.error }),
    revision: run.revision,
  };
}

interface Slot {
  readonly record: AdmissionRecord;
  readonly member: AdmissionMember;
}

function keyOf(ref: AttemptRef): string {
  return `${ref.runId}\0${ref.attemptId}`;
}

function observe(snapshots: Map<string, AgentRun>, run: AgentRun): void {
  const key = keyOf(run);
  const previous = snapshots.get(key);
  if (previous === undefined) {
    snapshots.set(key, run);
    return;
  }
  const oldTerminal = statePresentation(previous.state).terminal;
  const newTerminal = statePresentation(run.state).terminal;
  if (newTerminal !== oldTerminal ? newTerminal : run.revision > previous.revision) snapshots.set(key, run);
}

function resumeSource(run: AgentRun): AttemptRef | undefined {
  const source = run.reusedFrom;
  // resume/follow_up 带 parentRunId 和精确来源；真正复用是新 run 且有复用指纹。
  if (source?.runId === undefined || run.reuseKey !== undefined || run.parentRunId !== source.runId
    || (run.runId === source.runId && run.attemptId === source.attemptId)) return undefined;
  return { runId: source.runId, attemptId: source.attemptId };
}

function standalone(run: AgentRun, now: number, association: 'legacy' | 'unavailable' | 'reuse'): DelegationViewModel {
  const members = [projectAttempt(run, now)];
  return { key: `${association}:${run.runId}`, goal: run.task, mode: run.mode, createdAt: run.queuedAt, association, members, ...countAttemptStates(members) };
}

/** 仅 current 中的快照会进入视图；历史快照只用于验证精确前驱，不回填缺失成员。 */
export function projectDelegations(
  runs: readonly AgentRun[], admissions: readonly AdmissionRecord[] | undefined, now: number, history: readonly AgentRun[] = [],
): readonly DelegationViewModel[] {
  const current = new Map<string, AgentRun>();
  for (const run of runs) {
    if (isMissingExecution(run.availability, run.error, run.startedAt)) continue;
    observe(current, run);
  }
  if (admissions === undefined) return [...current.values()].map((run) => standalone(run, now, 'unavailable'));

  const exact = new Map<string, Slot[]>();
  const byRun = new Map<string, Slot[]>();
  const byAdmission = new Map<string, Slot[]>();
  for (const record of admissions) {
    if (byAdmission.has(record.admissionId)) continue;
    const slots = record.members.map((member) => ({ record, member })).sort((a, b) => a.member.index - b.member.index);
    byAdmission.set(record.admissionId, slots);
    for (const slot of slots) {
      const { runId, initialAttemptId } = slot.member;
      for (const [index, key] of [[exact, keyOf({ runId, attemptId: initialAttemptId })], [byRun, runId]] as const) {
        const existing = index.get(key);
        if (existing === undefined) index.set(key, [slot]);
        else existing.push(slot);
      }
    }
  }
  const historical = new Map<string, AgentRun>();
  for (const run of history) if (!current.has(keyOf(run))) observe(historical, run);

  const matched = new Map<Slot, AgentRun[]>();
  const ambiguities = new Set<Slot>();
  const ancestorRefs = new Set<string>();
  const resumedSlots = new Set<Slot>();
  const result: DelegationViewModel[] = [];
  for (const run of current.values()) {
    const ownKey = keyOf(run);
    let key = ownKey;
    let anchor: Slot | undefined;
    let conflict = false;
    const lineage = new Set<string>();
    const aliases: Slot[] = [];
    while (true) {
      if (lineage.has(key)) { conflict = true; break; }
      lineage.add(key);
      const claims = exact.get(key);
      if (claims !== undefined) {
        if (claims.length !== 1 || claims[0]!.member.agentId !== run.agentId) {
          for (const slot of claims) ambiguities.add(slot);
          conflict = true;
          break;
        }
        if (anchor !== undefined) {
          if (anchor.record.members.length !== 1) { conflict = true; break; }
          aliases.push(anchor);
        }
        anchor = claims[0];
      }
      const snapshot = current.get(key) ?? historical.get(key);
      if (snapshot === undefined) break;
      const source = resumeSource(snapshot);
      if (source === undefined) break;
      const sourceKey = keyOf(source);
      const sourceSnapshot = current.get(sourceKey) ?? historical.get(sourceKey);
      if (sourceSnapshot !== undefined && (sourceSnapshot.sessionId !== run.sessionId || sourceSnapshot.agentId !== run.agentId)) break;
      key = sourceKey;
    }

    if (anchor !== undefined && !conflict) {
      const candidates = matched.get(anchor);
      if (candidates === undefined) matched.set(anchor, [run]);
      else candidates.push(run);
      for (const alias of aliases) resumedSlots.add(alias);
      for (const ancestor of lineage) if (ancestor !== ownKey) ancestorRefs.add(ancestor);
    } else {
      const sameRun = byRun.get(run.runId);
      if (sameRun !== undefined) for (const slot of sameRun) ambiguities.add(slot);
      else if (!conflict) result.push(standalone(run, now, run.reuseKey === undefined ? 'legacy' : 'reuse'));
      if (anchor !== undefined) ambiguities.add(anchor);
    }
  }

  for (const slots of byAdmission.values()) {
    if (slots.length === 0 || slots.every((slot) => resumedSlots.has(slot))) continue;
    const record = slots[0]!.record;
    const members = slots.map((slot): AgentProgressView => {
      const candidates = matched.get(slot)?.filter((run) => !ancestorRefs.has(keyOf(run)));
      if (candidates?.length === 1) return projectAttempt(candidates[0]!, now, slot.member);
      const { index, name, agentId, task } = slot.member;
      return {
        itemIndex: index, agentId, ...(name === undefined ? {} : { name }), task, mode: record.mode,
        state: ambiguities.has(slot) || (candidates?.length ?? 0) > 1 ? 'ambiguous' : 'missing', availability: 'unknown',
      };
    });
    const association = members.some((member) => member.state === 'ambiguous') ? 'ambiguous' : 'admission';
    result.push({ key: record.delegationId, goal: record.goal, mode: record.mode, createdAt: record.createdAt, association, members, ...countAttemptStates(members) });
  }
  return result;
}
