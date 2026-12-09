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

export interface GateFailure { id: string; name?: string; reason: string; expected?: string; actual?: string }
export declare function validateManifest(manifest: unknown): string[];
export declare function evaluateAutomated(manifest: { requirements?: Array<{ id: string; automated?: string[] }> }, entries: readonly TapEntry[]): { passed: Array<{ id: string; name: string }>; failures: GateFailure[]; pass: boolean };
export declare function evaluateManual(manifest: unknown, options: { platform?: string; evidenceRoot?: string; stage?: 'preinstall' | 'postinstall' }): Promise<{ passed: unknown[]; pending: GateFailure[]; failures: GateFailure[]; pass: boolean }>;
export declare function verifyCandidates(manifest: { candidates?: Record<string, { file: string; sha256: string; version?: string }> }, candidateDir?: string): Promise<{ pass: boolean; checks: unknown[] }>;
export declare function evaluateUiGate(options: { manifestPath?: string; entries?: readonly TapEntry[]; platform?: string; evidenceRoot?: string; candidateDir?: string; stage?: string }): Promise<{ pass: boolean; installEligible: boolean; errors: string[]; automated: { passed: unknown[]; failures: GateFailure[] }; manual: { passed: unknown[]; pending: GateFailure[]; failures: GateFailure[] }; candidates: { pass: boolean; checks: unknown[] } }>;
export declare function verifyRelease(options: {
  requireMandatory: boolean;
  skipTests: boolean;
  skipPack: boolean;
  full?: boolean;
  stage?: 'preinstall' | 'postinstall';
  platform?: string;
  candidateDir?: string;
  manifestPath?: string;
  evidenceRoot?: string;
  report?: string;
}): Promise<{ commit: string; platform: string; versions: Record<string, string>; steps: unknown[]; pass: boolean; errors: string[]; uiGate?: unknown; candidates?: unknown }>;
