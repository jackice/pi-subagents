import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
if (root === undefined) throw new Error('usage: h0-resolver.mjs <install-root>');
const consumers = [
  '@jackice/pi-subagents',
  '@jackice/pi-prompt',
  '@jackice/pi-session-todo',
  '@jackice/pi-approval-gate',
  '@jackice/pi-message-metrics',
  '@jackice/pi-tool-ui',
];

function packageJsonFor(entry) {
  let dir = path.dirname(entry);
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, 'package.json');
    if (existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  return undefined;
}

const result = [];
for (const name of consumers) {
  const consumerDir = path.join(root, 'node_modules', name);
  const consumerPkg = path.join(consumerDir, 'package.json');
  const record = { consumer: name, installed: existsSync(consumerPkg) };
  if (record.installed) {
    const consumer = JSON.parse(readFileSync(consumerPkg, 'utf8'));
    record.version = consumer.version;
    record.declaredPiUi = consumer.dependencies?.['@jackice/pi-ui'] ?? consumer.peerDependencies?.['@jackice/pi-ui'] ?? null;
    try {
      const require = createRequire(consumerPkg);
      const entry = require.resolve('@jackice/pi-ui');
      const pkgFile = packageJsonFor(entry);
      const pkg = pkgFile === undefined ? undefined : JSON.parse(readFileSync(pkgFile, 'utf8'));
      const exportsList = await import(pathToFileURL(entry).href);
      record.piUi = {
        entry,
        packageJson: pkgFile,
        version: pkg?.version,
        entrySha256: createHash('sha256').update(readFileSync(entry)).digest('hex'),
        exports: Object.keys(exportsList).sort(),
      };
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error);
    }
  }
  result.push(record);
}

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
