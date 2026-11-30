#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d /tmp/p0-typecheck-XXXXXX)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
npm init -y >/dev/null
npm install @earendil-works/pi-coding-agent@1.6.1 @earendil-works/pi-ai@1.6.1 typescript@5.9.3 @types/node --no-audit --no-fund >/dev/null 2>&1
cp "$root/signatures.ts" "$root/negative.ts" "$root/tsconfig.json" "$root/tsconfig.negative.json" .
echo '## sdk version'
node -p "JSON.parse(require('fs').readFileSync('node_modules/@earendil-works/pi-coding-agent/package.json', 'utf8')).version"
echo '## tsc version'
npx tsc --version
echo '## tsc showConfig'
npx tsc -p tsconfig.json --showConfig | grep -E 'strict|skipLibCheck|moduleResolution|include' | head -10
echo '## resolved SDK declarations'
npx tsc -p tsconfig.json --noEmit --listFiles | grep '@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts' | head -2
echo '## compile public signatures'
set +e
npx tsc -p tsconfig.json --noEmit
status=$?
set -e
echo "exit=$status"
if [ "$status" -ne 0 ]; then exit "$status"; fi
echo '## negative control'
set +e
npx tsc -p tsconfig.negative.json --noEmit
neg_status=$?
set -e
echo "exit=$neg_status"
if [ "$neg_status" -eq 0 ]; then echo 'negative control unexpectedly compiled'; exit 1; fi
