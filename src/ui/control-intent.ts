import type { ControlState, ControlTarget } from '../storage/control-store.ts';

/** Hub/Dashboard 共用的控制意图；只携带精确 ref 与授权 token。 */
export interface DashboardControlIntent {
  readonly ref: ControlTarget;
  readonly scopeToken: string;
  readonly commandId: string;
}

export interface DashboardControlReceipt {
  readonly state: ControlState;
  readonly reason?: string;
}
