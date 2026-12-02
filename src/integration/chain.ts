import type { SddCoordinator } from './sdd.ts';

export interface ChainStep {
  nodeId: string;
  role: string;
  agentId: string;
  task: string;
}

export interface ChainContext {
  cwd: string;
  mode: 'foreground' | 'background';
  correlationPrefix: string;
}

/** Runs a fixed, caller-supplied sequence. Failures stop the chain. */
export async function runChain(coordinator: SddCoordinator, steps: readonly ChainStep[], context: ChainContext) {
  const results = [];
  for (const step of steps) {
    const result = await coordinator.execute({
      role: step.role,
      agentId: step.agentId,
      task: step.task,
      mode: context.mode,
      cwd: context.cwd,
      correlation: `${context.correlationPrefix}:${step.nodeId}`,
    });
    results.push(result);
    if (result.run.state !== 'succeeded') break;
  }
  return results;
}
