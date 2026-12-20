#!/usr/bin/env bash
set -euo pipefail

: "${IDENPLANE_URL:?Set IDENPLANE_URL to the running test server}"
: "${IDENPLANE_ADMIN_TOKEN:?Set IDENPLANE_ADMIN_TOKEN to its admin API key}"
# Only the Playwright process needs the admin key.
admin_key="$IDENPLANE_ADMIN_TOKEN"
unset IDENPLANE_ADMIN_TOKEN

for package in idenplane-js idenplane-vue; do
  npm ci --prefix "packages/$package"
  npm run build --prefix "packages/$package"
done

cd e2e-frameworks/vue
npm ci
npx playwright install --with-deps chromium

# Vite embeds these public values. Playwright provisions the same realm at test time.
VITE_IDENPLANE_REALM="vue-$(node -p 'crypto.randomUUID()')"
export VITE_IDENPLANE_REALM
export VITE_IDENPLANE_URL="${IDENPLANE_URL%/}"
npm run build

# Launch Vite directly so the trap owns the server PID.
./node_modules/.bin/vite preview --port 5173 --strictPort &
preview_pid=$!
stop_preview() {
  kill "$preview_pid" 2>/dev/null || true
  wait "$preview_pid" 2>/dev/null || true
}
trap stop_preview EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node --input-type=module - "$preview_pid" <<'JS'
import { setTimeout as sleep } from 'node:timers/promises';

const url = 'http://localhost:5173/';
const deadline = Date.now() + 30_000;
while (true) {
  process.kill(Number(process.argv[2]), 0); // Fail if Vite exited during startup.
  const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(() => null);
  if (response?.ok) break;
  if (Date.now() >= deadline) throw new Error(`Vite preview did not start at ${url}`);
  await sleep(250);
}
JS

IDENPLANE_ADMIN_TOKEN="$admin_key" npm test
kill -0 "$preview_pid"
