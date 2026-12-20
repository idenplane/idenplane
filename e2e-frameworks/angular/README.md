# Angular browser sign-in

Chromium runs the production AOT app against a live Idenplane server. It checks
the signed-out dashboard redirect, hosted sign-in with PKCE, the email from
`AuthService`, and the UserInfo subject before and after a reload. It verifies
that the interceptor sends the issued bearer token to UserInfo and leaves
`/assets/x.json` without an Authorization header. Logout must end both the
OAuth and browser SSO sessions.

## Run locally

Use Node 24 and Bash. Start a local Idenplane test server at
`http://localhost:3000` with `ADMIN_MFA_REQUIRED=false` and the matching admin
API key. Leave port 4200 free.

From the repository root, generate the app lockfile if it is missing with
`npm install --package-lock-only --prefix e2e-frameworks/angular`. Then run

```bash
export IDENPLANE_URL=http://localhost:3000
export IDENPLANE_ADMIN_TOKEN=dev-admin-key
bash e2e-frameworks/angular/ci.sh
```

The script builds both local SDKs, installs Chromium and its system dependencies,
and serves the app at `http://localhost:4200`. Playwright creates and deletes a
temporary realm. The script stops the app on exit.
