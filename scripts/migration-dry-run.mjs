import { migrationDryRun } from '../src/integration/migration-dry-run.ts';
const report = migrationDryRun({
  agentDir: process.env.PI_CODING_AGENT_DIR ?? `${process.env.HOME}/.pi/agent`,
  cwd: process.cwd(),
  projectTrusted: process.env.PI_PROJECT_TRUSTED === '1',
});
console.log(JSON.stringify(report, null, 2));
