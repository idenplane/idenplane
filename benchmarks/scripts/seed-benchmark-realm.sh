#!/usr/bin/env bash
# Creates the realm, confidential client and user the k6 scenarios sign in
# with, through the admin API of a running Idenplane. Rate limiting and
# brute-force lockout are off for this realm only, so the load isn't answered
# with 429s or locked accounts.
#
#   TARGET_URL         admin API base (default http://localhost:3001)
#   ADMIN_API_KEY      required
#   REALM_NAME, TEST_CLIENT_ID, TEST_USERNAME, TEST_PASSWORD  (defaults below)
#   TEST_REDIRECT_URI  the client's redirect URI (default http://localhost/callback)
#
# Prints KEY=value lines (including the generated TEST_CLIENT_SECRET) for the
# caller to export; in GitHub Actions they are appended to $GITHUB_ENV.
set -euo pipefail

TARGET_URL="${TARGET_URL:-http://localhost:3001}"
REALM_NAME="${REALM_NAME:-benchmark}"
TEST_CLIENT_ID="${TEST_CLIENT_ID:-benchmark-client}"
TEST_USERNAME="${TEST_USERNAME:-benchuser}"
TEST_PASSWORD="${TEST_PASSWORD:-Bench-$(openssl rand -hex 12)}"
TEST_REDIRECT_URI="${TEST_REDIRECT_URI:-http://localhost/callback}"
: "${ADMIN_API_KEY:?Set ADMIN_API_KEY}"

api() {
  local method="$1" path="$2" body="$3"
  curl -fsS -X "$method" "${TARGET_URL}${path}" \
    -H "x-admin-api-key: ${ADMIN_API_KEY}" \
    -H 'Content-Type: application/json' \
    -d "$body"
}

api POST /admin/realms "$(cat <<JSON
{"name":"${REALM_NAME}","enabled":true,"rateLimitEnabled":false,"bruteForceEnabled":false}
JSON
)" >/dev/null

# Users sign in with the authorization code grant on the hosted login page
# (Idenplane 1.0 removed the password grant); client_credentials is for the
# machine-token scenarios.
client_json="$(api POST "/admin/realms/${REALM_NAME}/clients" "$(cat <<JSON
{"clientId":"${TEST_CLIENT_ID}","clientType":"CONFIDENTIAL","enabled":true,
 "grantTypes":["authorization_code","refresh_token","client_credentials"],
 "redirectUris":["${TEST_REDIRECT_URI}"]}
JSON
)")"
TEST_CLIENT_SECRET="$(printf '%s' "$client_json" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const s=JSON.parse(d).clientSecret;if(!s){process.exit(1)}process.stdout.write(s)})')"

api POST "/admin/realms/${REALM_NAME}/users" "$(cat <<JSON
{"username":"${TEST_USERNAME}","email":"${TEST_USERNAME}@example.com","enabled":true,
 "emailVerified":true,"password":"${TEST_PASSWORD}"}
JSON
)" >/dev/null

# ── Prove the scenario's credentials work before any load is generated ─────
# The user signs in as the login scenario does: /auth, the login page, its
# form, the redirect with the code, the code redeemed with the PKCE verifier.
# Cookies are carried by hand: the hosted pages set Secure cookies, which
# curl does not send back over plain http.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
: >"$tmp/jar"
b64url() { base64 | tr '+/' '-_' | tr -d '=\n'; }
verifier="$(openssl rand 32 | b64url)"
challenge="$(printf '%s' "$verifier" | openssl dgst -sha256 -binary | b64url)"
state="$(openssl rand -hex 8)"
status="" location=""

# browse <method> <url> [curl args...]: one request, never following
# redirects. Sets $status and $location; the body is in $tmp/body.
browse() {
  local method="$1" url="$2" cookie
  shift 2
  cookie="$(awk -F'\t' '{ printf "%s%s=%s", (n++ ? "; " : ""), $1, $2 }' "$tmp/jar")"
  status="$(curl -sS -X "$method" -D "$tmp/headers" -o "$tmp/body" -w '%{http_code}' \
    ${cookie:+-H "Cookie: $cookie"} "$@" "$url")"
  # Set-Cookie: the latest value of each cookie wins, an empty one removes it.
  { cat "$tmp/jar"
    tr -d '\r' <"$tmp/headers" | awk 'tolower($0) ~ /^set-cookie:/ {
      sub(/^[^:]*: */, ""); sub(/;.*/, ""); i = index($0, "=")
      print substr($0, 1, i - 1) "\t" substr($0, i + 1) }'
  } | awk -F'\t' '{ if (!($1 in v)) k[++n] = $1; v[$1] = $2 }
      END { for (i = 1; i <= n; i++) if (v[k[i]] != "") print k[i] "\t" v[k[i]] }' >"$tmp/jar.next"
  mv "$tmp/jar.next" "$tmp/jar"
  location="$(tr -d '\r' <"$tmp/headers" | sed -n 's/^[Ll]ocation: *//p' | head -n 1)"
}

# The server may answer with absolute URLs on its own BASE_URL: keep the path.
on_target() {
  case "$1" in
    http://*|https://*) printf '%s%s' "$TARGET_URL" "/$(printf '%s' "$1" | cut -d/ -f4-)" ;;
    *) printf '%s%s' "$TARGET_URL" "$1" ;;
  esac
}

browse GET "${TARGET_URL}/realms/${REALM_NAME}/protocol/openid-connect/auth" -G \
  --data-urlencode "client_id=${TEST_CLIENT_ID}" \
  --data-urlencode "redirect_uri=${TEST_REDIRECT_URI}" \
  --data-urlencode response_type=code --data-urlencode "scope=openid profile" \
  --data-urlencode "state=${state}" --data-urlencode "nonce=$(openssl rand -hex 8)" \
  --data-urlencode "code_challenge=${challenge}" --data-urlencode code_challenge_method=S256
posted=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  case "$location" in "${TEST_REDIRECT_URI}"*) break ;; esac
  if [ -n "$location" ] && [ "${status:0:1}" = 3 ]; then
    browse GET "$(on_target "$location")"
  elif [ "$status" = 200 ] && [ -z "$posted" ] && grep -q 'name="password"' "$tmp/body"; then
    posted=1
    # The form's action, then its hidden fields (CSRF token, OAuth
    # parameters) form-encoded, read with node from the page on stdin.
    form="$(node -e '
      let html = "";
      process.stdin.on("data", (c) => (html += c)).on("end", () => {
        const ent = { "&amp;": "&", "&quot;": "\"", "&#x27;": "\x27", "&#39;": "\x27", "&lt;": "<", "&gt;": ">", "&#x3D;": "=", "&#x60;": "`", "&#x2F;": "/" };
        const decode = (s) => s.replace(/&(?:amp|quot|#x27|#39|lt|gt|#x3D|#x60|#x2F);/g, (e) => ent[e]);
        const start = html.search(/<form[^>]*method="POST"/i);
        const form = start >= 0 ? html.slice(start, html.indexOf("</form>", start)) : html;
        const action = /action="([^"]+)"/.exec(form);
        const fields = [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)]
          .map((m) => `${encodeURIComponent(m[1])}=${encodeURIComponent(decode(m[2]))}`);
        process.stdout.write(`${action ? decode(action[1]) : ""}\n${fields.join("&")}\n`);
      });' <"$tmp/body")"
    action="$(printf '%s\n' "$form" | sed -n 1p)"
    browse POST "$(on_target "${action:-/realms/${REALM_NAME}/login}")" \
      --data "$(printf '%s\n' "$form" | sed -n 2p)" \
      --data-urlencode "username=${TEST_USERNAME}" --data-urlencode "password=${TEST_PASSWORD}"
  else
    break
  fi
done
case "$location" in
  "${TEST_REDIRECT_URI}"*) ;;
  *) echo "Sign-in did not reach ${TEST_REDIRECT_URI} (HTTP ${status}): $(head -c 400 "$tmp/body")" >&2; exit 1 ;;
esac
query="${location#*\?}"
code="$(printf '%s' "&$query" | sed -n 's/.*&code=\([^&]*\).*/\1/p')"
[ -n "$code" ] && [ "$(printf '%s' "&$query" | sed -n 's/.*&state=\([^&]*\).*/\1/p')" = "$state" ] \
  || { echo "No code in the authorization response: ${location}" >&2; exit 1; }
# Preserve the rightmost failure status from pipefail if both steps fail.
token_status=0
token_json="$(curl -fsS -X POST "${TARGET_URL}/realms/${REALM_NAME}/protocol/openid-connect/token" \
  --data-urlencode grant_type=authorization_code \
  --data "code=${code}" \
  --data-urlencode "redirect_uri=${TEST_REDIRECT_URI}" \
  --data-urlencode "code_verifier=${verifier}" \
  --data-urlencode "client_id=${TEST_CLIENT_ID}" \
  --data-urlencode "client_secret=${TEST_CLIENT_SECRET}")" || token_status=$?
node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{if(!JSON.parse(d).access_token)process.exit(1)})' <<< "$token_json"
[ "$token_status" -eq 0 ] || exit "$token_status"

out="REALM_NAME=${REALM_NAME}
TEST_CLIENT_ID=${TEST_CLIENT_ID}
TEST_CLIENT_SECRET=${TEST_CLIENT_SECRET}
TEST_USERNAME=${TEST_USERNAME}
TEST_PASSWORD=${TEST_PASSWORD}
TEST_REDIRECT_URI=${TEST_REDIRECT_URI}"
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "::add-mask::${TEST_CLIENT_SECRET}"
  echo "::add-mask::${TEST_PASSWORD}"
  printf '%s\n' "$out" >> "$GITHUB_ENV"
else
  printf '%s\n' "$out"
fi
echo "Seeded realm ${REALM_NAME}; a sign-in on the hosted login page works." >&2
