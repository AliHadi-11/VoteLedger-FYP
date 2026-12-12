#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -x runtime/node/bin/node ]]; then
  exec runtime/node/bin/node scripts/launch.mjs "$@"
fi
exec node scripts/launch.mjs "$@"
