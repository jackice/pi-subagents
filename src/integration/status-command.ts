export const STATUS_USAGE = 'Usage: /subagents status';

export type ParsedStatusArgs = { kind: 'help' } | { kind: 'status' };

export class StatusCommandError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'StatusCommandError';
    this.code = code;
  }
}

export function parseStatusArgs(raw: string): ParsedStatusArgs {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return { kind: 'status' };
  if (tokens[0] === 'help' || tokens[0] === '--help') return { kind: 'help' };
  throw new StatusCommandError(`unknown argument: ${String(tokens[0])}`, 'USAGE');
}
