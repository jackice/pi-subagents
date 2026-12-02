import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
}

export interface ReviewPackage {
  file: string;
  head: string;
  status: string;
  diff: string;
  files: Array<{ path: string; sha256: string }>;
}

export function buildReviewPackage(cwd: string, outputDir: string, label: string): ReviewPackage {
  const head = git(cwd, ['rev-parse', 'HEAD']);
  const status = git(cwd, ['status', '--short']);
  const diff = git(cwd, ['diff', 'HEAD']);
  const names = status.split('\n').filter((line) => line.trim().length > 0 && !line.startsWith('##')).map((line) => line.slice(3).trim());
  const files = names.map((name) => {
    const file = path.join(cwd, name);
    let sha256 = 'missing';
    try { sha256 = createHash('sha256').update(readFileSync(file)).digest('hex'); } catch { /* deleted files are listed without a hash */ }
    return { path: name, sha256 };
  });
  const safeLabel = label.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'package';
  const file = path.join(outputDir, `review-${safeLabel}.md`);
  mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  const lines = [
    `# Review package ${label}`,
    '',
    `- cwd: \`${cwd}\``,
    `- HEAD: \`${head}\``,
    '',
    '## Status',
    '',
    '```text',
    status.length === 0 ? '(clean)' : status,
    '```',
    '',
    '## Files',
    '',
    ...files.map((item) => `- \`${item.path}\` sha256=\`${item.sha256}\``),
    '',
    '## Diff',
    '',
    '```diff',
    diff,
    '```',
    '',
  ];
  writeFileSync(file, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
  return { file, head, status, diff, files };
}
