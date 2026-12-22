# Vue browser sign-in

Chromium runs the production Vue app at `http://localhost:5173`. It checks the
signed-out dashboard guard, hosted PKCE sign-in, the username, a bearer-authenticated
UserInfo request via `useUser().refresh()`, same-tab reload, and logout. The
admin API confirms both OAuth and SSO sessions end.

Use Node 24 and Bash from the repository root. Start a test server at
`http://localhost:3000` with `ADMIN_MFA_REQUIRED=false` and the matching admin
API key. Leave port 5173 free.

```bash
export IDENPLANE_URL=http://localhost:3000
export IDENPLANE_ADMIN_TOKEN=dev-admin-key
bash e2e-frameworks/vue/ci.sh
```

The script builds both local SDKs, installs the app and Chromium, builds the app,
and runs Playwright against Vite preview. Each run provisions a new realm with
a public client and test user. Playwright deletes it after the run, and the
script stops Vite.
