#!/usr/bin/env bash
# Type checks and tests the interface in the checkout that ./build.sh made, then tests the server.
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
export TMPDIR="$root/.build/tmp"
bin="$root/.build/t3code/node_modules/.bin"
[ -x "$bin/vp" ] || { echo "Run ./build.sh first." >&2; exit 1; }
cd "$root/.build/t3code/apps/web"
"$bin/effect-tsgo" tsc --noEmit -p tsconfig.json
"$bin/vp" test run --project unit src/components/captains
"$bin/vp" fmt --check src/components/captains src/routes/_chat.rooms.*
cd "$root"
node --test server/
