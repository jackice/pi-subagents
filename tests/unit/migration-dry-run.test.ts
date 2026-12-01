import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { migrationDryRun } from '../../src/integration/migration-dry-run.ts';

const AGENT = '---\nname: worker\ndescription: Worker\ntools: read\n---\nWork.\n';

test('reports old settings without writing them', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'migration-dry-'));
  try {
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), AGENT, 'utf8');
    const settingsPath = path.join(agentDir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({
      subagents: {
        timeout: 60,
        agentOverrides: { worker: { permissions: ['write'], excludeTools: ['bash'] } },
      },
    }), 'utf8');
    const before = createHash('sha256').update(await readFile(settingsPath)).digest('hex');
    const report = migrationDryRun({ agentDir, cwd });
    const after = createHash('sha256').update(await readFile(settingsPath)).digest('hex');
    assert.equal(after, before);
    assert.equal(report.agents[0]?.id, 'worker');
    assert.deepEqual(report.overrides[0]?.keys.sort(), ['excludeTools', 'permissions']);
    assert.ok(report.warnings.some((warning) => warning.includes('permissions')));
    assert.ok(report.warnings.some((warning) => warning.includes('timeout')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
