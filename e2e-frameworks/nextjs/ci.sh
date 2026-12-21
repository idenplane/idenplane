#!/usr/bin/env bash
set -euo pipefail

: "${IDENPLANE_URL:?Set IDENPLANE_URL to the running Idenplane server}"
: "${IDENPLANE_ADMIN_TOKEN:?Set IDENPLANE_ADMIN_TOKEN to its admin API key}"
# Only Playwright needs the admin key. The backend job may run with NODE_ENV=test.
export -n IDENPLANE_ADMIN_TOKEN
unset NODE_ENV
export NEXT_TELEMETRY_DISABLED=1

suite="$PWD/e2e-frameworks/nextjs"
app="$PWD/examples/nextjs-quickstart"
work="$(mktemp -d)"
app_pid=

cleanup() {
  local status=$?
  if [[ -n "$app_pid" ]]; then
    kill "$app_pid" 2>/dev/null || true
    wait "$app_pid" 2>/dev/null || true
  fi
  rm -rf -- "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The wrapper resolves the core's declarations through file:../idenplane-js.
for package in idenplane-js idenplane-nextjs; do
  (
    cd "packages/$package"
    npm ci
    npm run build
    npm pack --pack-destination "$work"
  )
done

(
  cd "$suite"
  npm ci
  npx playwright install --with-deps chromium
)

# NEXT_PUBLIC_* is inlined by next build. Setup creates this same realm later.
realm="nextjs-$(node -p 'crypto.randomUUID()')"
export NEXT_PUBLIC_IDENPLANE_SERVER_URL="${IDENPLANE_URL%/}"
export NEXT_PUBLIC_IDENPLANE_REALM="$realm"
export NEXT_PUBLIC_IDENPLANE_CLIENT_ID=nextjs-e2e
export NEXT_PUBLIC_IDENPLANE_REDIRECT_URI=http://localhost:3100/callback
export IDENPLANE_INTERNAL_URL="$NEXT_PUBLIC_IDENPLANE_SERVER_URL"

(
  cd "$app"
  npm ci
  # Keep the quickstart lockfile and its React installation. Replace the two
  # registry packages completely so missing files in a local pack fail the build.
  for package in idenplane-sdk idenplane-nextjs; do
    mv "node_modules/$package" "$work/$package"
    mkdir "node_modules/$package"
    tar -xzf "$work/$package"-*.tgz -C "node_modules/$package" --strip-components=1
  done
  npm run build
)

# The quickstart's npm start hardcodes 3001. Keep the Next process's own PID.
(
  cd "$app"
  exec ./node_modules/.bin/next start -p 3100
) &
app_pid=$!

for attempt in {1..60}; do
  if ! kill -0 "$app_pid" 2>/dev/null; then
    echo "Next.js exited before it was ready" >&2
    exit 1
  fi
  if curl -fs --max-time 2 http://localhost:3100/ >/dev/null; then
    break
  fi
  if (( attempt == 60 )); then
    echo "Timed out waiting for http://localhost:3100/" >&2
    exit 1
  fi
  sleep 1
done

cd "$suite"
IDENPLANE_ADMIN_TOKEN="$IDENPLANE_ADMIN_TOKEN" npm test
