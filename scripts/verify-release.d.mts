export interface TapEntry {
  name: string;
  ok: boolean;
  skip: boolean;
  directive?: string;
}

export declare function parseTap(tap: string): TapEntry[];
export declare function mandatoryEntries(entries: readonly TapEntry[]): TapEntry[];
export declare function mandatoryViolations(entries: readonly TapEntry[]): string[];
export declare function verifyRelease(options: {
  requireMandatory: boolean;
  skipTests: boolean;
  skipPack: boolean;
  report?: string;
}): Promise<{
  commit: string;
  platform: string;
  versions: Record<string, string>;
  steps: Array<{ name: string; command: string; exitCode: number; durationMs: number }>;
  tests?: { total: number; pass: number; fail: number; skipped: number; mandatory: number; violations: string[] };
  tarball?: { file: string; sha256: string; files: number; size: number };
  pass: boolean;
}>;
