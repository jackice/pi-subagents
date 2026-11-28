#!/usr/bin/env bash
set -euo pipefail

VERSION="${PI_BASELINE_VERSION:-1.6.1}"
ROOT="${PI_BASELINE_DIR:-$PWD/.baseline/pi161}"

mkdir -p "$ROOT"
cd "$ROOT"
if [ ! -f package.json ]; then
  npm init -y >/dev/null
fi
if [ ! -x node_modules/.bin/pi ]; then
  npm install --no-audit --no-fund "@earendil-works/pi-coding-agent@${VERSION}"
fi

ACTUAL="$(node_modules/.bin/pi --version)"
if [ "$ACTUAL" != "$VERSION" ]; then
  echo "baseline mismatch: expected $VERSION, got $ACTUAL" >&2
  exit 1
fi
printf '%s\n' "$ROOT/node_modules/.bin/pi"
