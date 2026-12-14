# Real-app OIDC interoperability

Every interop bug found with a real app gets a step here in the same PR.

One Chromium spec per app starts at the app's sign-in control, uses Idenplane's hosted sign-in page, and checks the signed-in identity. Each spec uses Back and Forward, reloads the hosted page, and checks that the app gets its original OIDC state. The second login starts in a clean browser context seeded with only Idenplane cookies.

| App | OIDC configuration and coverage |
| --- | --- |
| Gitea 28.4.0 | `gitea admin auth add-oauth` registers the discovery URL. The spec checks the visitor's email in Gitea settings. Gitea signs out at Idenplane too, with `client_id` and its root URL as `post_logout_redirect_uri` (no ID token hint): the spec checks it returns to Gitea and the next sign-in asks for the password. [Gitea CLI](https://docs.gitea.com/administration/command-line/#admin) |
| Grafana 13.3.3 | Generic OAuth gets the authorization, token, UserInfo, JWKS and end-session URLs from discovery. The spec checks profile email, the organization `Admin` role from `interop-admins`, refresh on an authenticated organization request, and browser logout through `signout_redirect_url`. Grafana can refresh during logout, so the test waits for the original token to expire before using Grafana's logout route. [Generic OAuth](https://grafana.com/docs/grafana/latest/setup-grafana/configure-access/configure-authentication/generic-oauth/) |
| Nextcloud 35.0.4 | `user_oidc` 8.13.0 is downloaded, verified by SHA-256 and enabled from `custom_apps`. The provider uses discovery, UserInfo enrichment, login token storage and the original ID token as its logout hint. The spec checks the provisioned profile, refresh on a signed-in request, and the expired hint at logout. [user_oidc 8.13.0](https://github.com/nextcloud/user_oidc/tree/v8.13.0) |
| oauth2-proxy 7.15.6 | Generic OIDC uses the issuer URL, verifies nonce, requests S256 PKCE and requires `interop-admins`. A Node listener on port 4280 echoes the `X-Forwarded-Email` and `X-Forwarded-Preferred-Username` headers. Do not set `--user-id-claim`: it is the old name of `--oidc-email-claim`, so pointing it at `preferred_username` makes the proxy refuse every user under `--email-domain`. The spec checks upstream access with and without group membership, and refresh after expiry with `--cookie-refresh=30s`, then follows the proxy's `sign_out?rd=…` browser redirect in the original session. The redirect uses `client_id` to identify the app at Idenplane. [Proxy configuration](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview/), [Sign-out endpoint](https://oauth2-proxy.github.io/oauth2-proxy/features/endpoints/#sign-out) |
| Spring Boot 4.2.0 | Spring Security discovers the issuer on Java 17. The spec checks `sub`, email and groups in the app, calls UserInfo through `OAuth2AuthorizedClientManager` before and after access token expiry, and verifies the expired hint sent by `OidcClientInitiatedLogoutSuccessHandler`. [Spring Security OAuth2 client](https://docs.spring.io/spring-security/reference/servlet/oauth2/client/index.html) |

The admin API creates the `interop` realm, its verified visitor and five confidential clients with exact callback and post-logout URLs. Idenplane generates the client secrets. The realm's documented `accessTokenLifespan` applies to both the access token and the ID token. The documented group membership mapper is assigned as a default client scope and emits short group names in the ID token and UserInfo. The suite checks refresh grants through the realm's `TOKEN_REFRESH` events and checks that Idenplane ended the token's application session when a client sends an expired logout hint. [Realm, client and mapper settings](../docs/docs/configuration/options.md#groups-claim)

## Run one app locally

Use a fresh disposable checkout with Docker Compose, Node 24 and an available browser installation. Add this line to the host's `/etc/hosts` so Node and the JVM resolve the same names as Chromium.

```text
127.0.0.1 idenplane.localhost gitea.localhost grafana.localhost nextcloud.localhost oauth2-proxy.localhost spring.localhost
```

Chromium already resolves `*.localhost` to loopback. Compose publishes the apps on ports 3001–3004 and sets `BASE_URL=http://idenplane.localhost:3000` and the `idenplane.localhost` network alias on Idenplane. Keep the issuer browser- and container-visible at that exact URL, including the port. Spring listens on the host on port 3005. Nextcloud shares Idenplane's Docker network namespace because libcurl resolves `*.localhost` to loopback directly. The Nextcloud override publishes port 3003 on that namespace and enables `allow_local_remote_servers` and `user_oidc`'s `allow_insecure_http` for the disposable Nextcloud install.

Run from the checkout root. Select the app by changing `app` and the Playwright file filter.

```bash
app=gitea
export COMPOSE_PROJECT_NAME=idenplane-interop
export IDENPLANE_IMAGE=idenplane:interop

docker build -t "$IDENPLANE_IMAGE" .
(cd interop && npm ci && npx playwright install --with-deps chromium)

node scripts/setup-env.cjs # Run once to generate the checkout's .env.
docker compose --env-file .env.example --env-file .env -f docker-compose.yml \
  -f walkthrough/compose.mail.yml -f interop/compose.yml -f "interop/$app/compose.yml" \
  up -d --wait --wait-timeout 180 app mail

node interop/setup.mjs "$app"
(cd interop && npx playwright test gitea)
```

For Spring, build with `(cd interop/spring && ./mvnw -B -ntp package)` before starting the app. For Spring and oauth2-proxy, the setup command stays in the foreground to run the host process. Use a second terminal to run Playwright after the app reports ready, or run `node interop/setup.mjs "$app" --test` to have setup run the matching spec and stop the host process afterward.

To remove the disposable stack and its database before switching apps or reseeding, run this from the checkout root with the same `app` and Compose project name.

```bash
docker compose --env-file .env.example --env-file .env -f docker-compose.yml \
  -f walkthrough/compose.mail.yml -f interop/compose.yml -f "interop/$app/compose.yml" down -v
```

The workflow builds and saves one PR image, then downloads it into five independent installs. Failure artifacts include the Chromium trace, screenshots, Compose logs, host app logs when applicable, and the realm's login and admin events. The paths-filtered workflow can also run weekly or on demand.
