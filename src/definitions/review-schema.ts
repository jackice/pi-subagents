export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'findings'],
  properties: {
    verdict: { enum: ['pass', 'fail', 'blocked'] },
    summary: { type: 'string', minLength: 1, maxLength: 4000 },
    findings: {
      type: 'array',
      maxItems: 200,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'message'],
        properties: {
          severity: { enum: ['critical', 'high', 'medium', 'low'] },
          message: { type: 'string', minLength: 1, maxLength: 4000 },
          file: { type: 'string', maxLength: 1024 },
          line: { type: 'integer', minimum: 0 },
        },
      },
    },
  },
} as const;

export interface ReviewFinding {
  severity: 'critical' | 'high' | 'medium' | 'low';
  message: string;
  file?: string;
  line?: number;
}

export interface ReviewReport {
  verdict: 'pass' | 'fail' | 'blocked';
  summary: string;
  findings: ReviewFinding[];
}

const REPORT_KEYS = new Set(['verdict', 'summary', 'findings']);
const FINDING_KEYS = new Set(['severity', 'message', 'file', 'line']);

export function parseReviewReport(value: unknown): ReviewReport {
  if (value === null || typeof value !== 'object') throw new Error('review report must be an object');
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!REPORT_KEYS.has(key)) throw new Error(`unexpected field in review report: ${key}`);
  }
  if (record.verdict !== 'pass' && record.verdict !== 'fail' && record.verdict !== 'blocked') throw new Error('invalid review verdict');
  if (typeof record.summary !== 'string' || record.summary.length === 0 || record.summary.length > 4000) throw new Error('invalid review summary');
  if (!Array.isArray(record.findings) || record.findings.length > 200) throw new Error('invalid review findings');
  const findings = record.findings.map((item) => {
    if (item === null || typeof item !== 'object') throw new Error('invalid review finding');
    const finding = item as Record<string, unknown>;
    for (const key of Object.keys(finding)) {
      if (!FINDING_KEYS.has(key)) throw new Error(`unexpected field in review finding: ${key}`);
    }
    if (!['critical', 'high', 'medium', 'low'].includes(String(finding.severity))) throw new Error('invalid finding severity');
    if (typeof finding.message !== 'string' || finding.message.length === 0 || finding.message.length > 4000) throw new Error('invalid finding message');
    if (finding.file !== undefined && (typeof finding.file !== 'string' || finding.file.length > 1024)) throw new Error('invalid finding file');
    if (finding.line !== undefined && (!Number.isSafeInteger(finding.line) || (finding.line as number) < 0)) throw new Error('invalid finding line');
    return { ...finding } as unknown as ReviewFinding;
  });
  return { verdict: record.verdict, summary: record.summary, findings };
}

/** 内置 reviewer 与既有 SDD 绑定的审查角色；不按"名字含 review"推断。 */
export const REVIEW_ROLE_IDS: ReadonlySet<string> = new Set(['reviewer', 'spec-reviewer', 'quality-reviewer']);

export function isReviewRole(agentId: string): boolean {
  return REVIEW_ROLE_IDS.has(agentId);
}

/** 结构化结果中的 verdict；不是合法 review report 时返回 undefined（UI 显示 unverified）。 */
export function reviewVerdictOf(value: unknown): ReviewReport['verdict'] | undefined {
  try {
    return parseReviewReport(value).verdict;
  } catch {
    return undefined;
  }
}
