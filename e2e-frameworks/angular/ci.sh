#!/usr/bin/env bash
set -euo pipefail

: "${IDENPLANE_URL:?Set IDENPLANE_URL to the running Idenplane server}"
: "${IDENPLANE_ADMIN_TOKEN:?Set IDENPLANE_ADMIN_TOKEN to its admin API key}"
export NG_CLI_ANALYTICS=false

work=$(mktemp -d)
app_pid=''
cleanup() {
  if [[ -n "$app_pid" ]]; then
    kill "$app_pid" 2>/dev/null || true
    wait "$app_pid" 2>/dev/null || true
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The Angular wrapper resolves its file: dependency's declarations from dist/.
for package in idenplane-js idenplane-angular; do
  npm ci --prefix "packages/$package" --include=dev
  npm run build --prefix "packages/$package"
  (cd "packages/$package" && npm pack --pack-destination "$work")
done

cd e2e-frameworks/angular
npm ci --include=dev
# As in angular-aot, use the checkout's tarballs and the app's single Angular runtime.
for package in idenplane-sdk idenplane-angular; do
  mkdir -p "node_modules/$package"
  tar -xzf "$work"/"$package"-*.tgz -C "node_modules/$package" --strip-components=1
done
npx playwright install --with-deps chromium
npm run build

node serve.mjs "$work/ready" &
app_pid=$!
for ((attempt=0; attempt<100; attempt++)); do
  kill -0 "$app_pid"
  [[ -f "$work/ready" ]] && break
  sleep 0.1
done
if [[ ! -f "$work/ready" ]]; then
  echo "Angular server did not start on port 4200" >&2
  exit 1
fi

npx playwright test
