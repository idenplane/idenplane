# Next.js sign-in against Idenplane

Chromium runs the [quickstart](../../examples/nextjs-quickstart) on
`http://localhost:3100` with the two SDKs built from this checkout. It checks
hosted PKCE login, the dashboard identity, a 401 without a token and a 200
with the same subject via **Load my profile**, same-tab reload, and logout
of both OAuth and SSO sessions.

The quickstart's signed-out dashboard shows a **Sign In** button. The test
follows it back to hosted login. A separate check serves `createAuthMiddleware`
on a temporary `127.0.0.1` port and checks Chromium follows its redirect to
the quickstart's sign-in page. The separate PostgreSQL-backed
`/server-session` demo is outside this flow.

## Run locally

Use Node 24, Bash, curl and tar. Start a disposable Idenplane server with
`BASE_URL=http://localhost:3000`, `ADMIN_API_KEY=dev-admin-key` and
`ADMIN_MFA_REQUIRED=false`. Leave port 3100 free.

If the suite lockfile is missing, generate it once with
`npm install --package-lock-only --prefix e2e-frameworks/nextjs`.
From the repository root run

```bash
export IDENPLANE_URL=http://localhost:3000
export IDENPLANE_ADMIN_TOKEN=dev-admin-key
bash e2e-frameworks/nextjs/ci.sh
```

The script installs dependencies and Chromium and runs a production build.
Playwright creates a unique realm with a public client and a test user,
then deletes the realm. The script stops Next.js on exit.
