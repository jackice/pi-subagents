import type { MigrationDryRunReport } from './migration-dry-run.ts';

export function formatSettingsDoctor(report: MigrationDryRunReport): string {
  const lines = [
    `agentDir: ${report.agentDir}`,
    `cwd: ${report.cwd}`,
    `projectTrusted: ${report.projectTrusted}`,
    `agents: ${report.agents.length}`,
    `overrides: ${report.overrides.length}`,
  ];
  for (const agent of report.agents) {
    const context = `project=${agent.context.inheritProjectContext} global=${agent.context.inheritGlobalContext} skills=${agent.context.inheritSkills}`;
    const extensions = agent.extensions === undefined ? '-' : agent.extensions.join(',');
    lines.push(`${agent.id} model=${agent.model ?? 'inherit'} thinking=${agent.thinking ?? 'default'} tools=${agent.tools.join(',')} required=${agent.requiredSkills.join(',') || '-'} optional=${agent.optionalSkills.join(',') || '-'} extensions=${extensions} ${context}`);
  }
  if (report.warnings.length > 0) {
    lines.push('warnings:');
    for (const warning of report.warnings) lines.push(`- ${warning}`);
  }
  return lines.join('\n');
}
