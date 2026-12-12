#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export VOTELEDGER_DATA="$(mktemp -d)"
export VOTELEDGER_SYNC_ENABLED=false VOTELEDGER_AUTO_ADMIN=false VOTELEDGER_ONLINE=false VOTELEDGER_LAN=false
export WEB_HOST=127.0.0.1 WEB_PORT=3000 API_PORT=4100 AI_PORT=5001 LEDGER_BASE_PORT=4111
export VOTELEDGER_ORIGIN=http://localhost:3000
export VOTELEDGER_PYTHON="$PWD/.venv/bin/python"
unset GOOGLE_APPLICATION_CREDENTIALS FIREBASE_PROJECT_ID FIRESTORE_DATABASE_ID FIRESTORE_EMULATOR_HOST
node scripts/launch.mjs --no-browser >"$VOTELEDGER_DATA/smoke.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for ((i=0;i<90;i++)); do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "Launcher exited. Local diagnostic log: $VOTELEDGER_DATA/smoke.log" >&2
    exit 1
  fi
  if node --input-type=module -e 'import {localFetch} from "./server/common.mjs"; const [web,ai,api]=await Promise.all([fetch("http://127.0.0.1:3000/",{signal:AbortSignal.timeout(1500)}),localFetch(5001,"/health",undefined,1500),localFetch(4100,"/health",undefined,1500)]); process.exit(web.ok&&ai.status==="ok"&&api.status==="ok"?0:1)' >/dev/null 2>&1; then
    echo "VoteLedger website, API and Python analytics responded successfully."
    exit 0
  fi
  sleep 1
done
echo "Timed out. Local diagnostic log: $VOTELEDGER_DATA/smoke.log" >&2
exit 1
