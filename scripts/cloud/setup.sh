#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export NEXT_TELEMETRY_DISABLED=1
node -e 'if (+process.versions.node.split(".")[0] < 22) throw new Error("Node.js 22 or later is required")'
npm ci --cache "$PWD/.npm-cache" --no-audit --no-fund
python3 -m venv .venv
.venv/bin/python -m pip install --no-cache-dir -r ai-module/requirements.txt
