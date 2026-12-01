# Changelog

All notable changes to Idenplane are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

For full per-commit detail, see the [GitHub Releases](https://github.com/idenplane/idenplane/releases).

## [Unreleased]

### Fixed

- **The Auth0 and Zitadel importers no longer store grant types Idenplane does not support.** Since 0.18.0 the admin API refuses a client `grantTypes` entry the server does not serve, but the importers still copied whatever the export listed, such as Auth0's or Zitadel's `implicit`, so the admin console refused to save the imported client until the value was removed by hand. Imported grant types are now filtered to the ones a client may list (the discovery document's `grant_types_supported`, the `device_code` alias and `urn:ietf:params:oauth:grant-type:mfa-otp`), and the migration report has a warning naming the client and the grant types that were dropped (dry runs included). Clients imported before keep their stored values.
- **The `midnight` theme has a "Sign in with a passkey" button.** 0.18.0 gave it passkey autofill only, so a browser without autofill support, or a user whose passkey the autofill list did not offer, could not sign in with a passkey, and a custom-flow passkey step without a password fallback showed nothing to sign in with at all. With passkeys on (`webAuthnEnabled`), the login page now has the button below the password form, as in the `idenplane` theme: it cancels the pending autofill request, asks for the passkey with the browser's dialog and signs in through the same endpoint, with the same checks; on a passkey-only step it is the page's only sign-in. Its label and "waiting for your device" text are new messages (`loginWithPasskey`, `loginPasskeyWaiting`) translated in all ten of the theme's languages. A theme that inherits `midnight`'s `login.hbs` gets the button too.
- **The sign-in CAPTCHA also covers custom authentication flows and password step-up.** 0.18.0's `captchaOnLogin` applied to the built-in sign-in page only, so a realm whose login is bound to a custom flow, and the password step-up (`acr=urn:idenplane:acr:password`), let an attacker keep guessing passwords without ever meeting the CAPTCHA. Both now apply the same rule: once the client IP or the account has `captchaLoginAfterFailures` failed sign-ins within `failureResetTime`, the CAPTCHA is checked before the password, a missing or wrong answer gets the same answer as a wrong password ("Invalid credentials" in a flow, "Invalid password" for step-up) and is not counted as a failure, and it fails closed when the provider cannot be reached.
  - **Custom flows:** `password` and `ldap` steps (and a password fallback of another step) show the widget on the step's page, with the provider added to the page's Content Security Policy only while it is shown, as the built-in page does. A refused CAPTCHA does not count as a failed attempt of the flow and never moves it to the step's fallback.
  - **Step-up:** `POST /realms/{realm}/step-up/verify` takes the answer in `captcha_token` (or the provider's own field), and a `401` "Invalid password" carries `"captcha_required": true` and the widget to render (`captcha`: `provider`, `site_key`, `script_url`, `token_field`) when the next attempt needs one; a challenge that asks for a password returns the same `captcha` object.

  See [Self-Registration and CAPTCHA](https://docs.idenplane.com/guides/registration-captcha).

- **The admin console sets where a protocol mapper's claims go.** 0.18.0 added the mapper switches `access.token.claim`, `id.token.claim` and `userinfo.token.claim`, but the console's mapper form only had a raw JSON config field, so they could only be set by typing them in. The form now has the checkboxes **Add to access token**, **Add to ID token** and **Add to userinfo**, all on for a new mapper as the API defaults it, with the rest of the config still edited as JSON (a switch typed there is overridden by its checkbox). The mapper list shows where each mapper's claims go (a mapper stored before 0.18.0 without switches shows "Access", as the server reads it), and a new **Edit** button changes an existing mapper's name, switches and config (`PUT .../client-scopes/{scopeId}/protocol-mappers/{mapperId}`).

### Security

- **A brute-force-locked account can no longer sign in with a passkey, and a blocked IP cannot either.** The brute-force protection locks an account after too many failed sign-ins (including failed passkey assertions), and since 0.17.0 blocks an IP after too many failures from it, but no passkey path checked either lock: a locked account, or anyone at a blocked IP, could still sign in with a passkey. The passkey sign-in now applies both, with the answers the password sign-in gives, on the login page's **Sign in with a passkey** button, passkey autofill (usernameless) and passkey steps in custom authentication flows:
  - a blocked IP is refused with `401` "Invalid credentials" before the assertion is looked at;
  - a locked account is refused with `401` "Account is temporarily locked. Please try again later." only once the passkey is proven (so the answer tells no one else whether the account is locked), and before the sign-in counts as a use of the passkey. In a custom flow it ends the sign-in like a locked password step.

### Before you upgrade

- **Password step-up and the sign-in CAPTCHA:** in a realm with `captchaOnLogin` on (the default for realms created since 0.18.0 with a complete CAPTCHA provider), a password step-up now needs a CAPTCHA answer after failed sign-ins, as the sign-in page does. A client that offers password step-up must render the widget from the `captcha` object of the `401` answer (`captcha_required: true`) and send the answer in `captcha_token`; until it does, a user who needs a CAPTCHA cannot complete a password step-up. The custom flows' password steps use the built-in templates' widget, so a custom `login.hbs` must render `captcha` (as 0.18.0 already asked for the sign-in page).

### Added

- **`private_key_jwt` client authentication (RFC 7523 §2.2, OpenID Connect Core §9).** A confidential client can authenticate with a short-lived JWT signed by a private key it holds, instead of sending a secret. Set the client's `tokenEndpointAuthMethod` to `private_key_jwt` and register its public keys with exactly one of `jwks` (an inline JWK Set: public RSA keys of 2048 bits or more, or P-256 keys) or `jwksUri` (https; fetched through the SSRF-safe client, cached for 5 minutes, and fetched again, at most every 30 seconds, when an assertion names an unknown `kid`). Such a client is created without a secret.
  - Accepted at every endpoint that authenticates a client: the token endpoint (all grants), introspection, revocation and device authorization. `client_id` is optional; without it the client is the assertion's `sub`.
  - The assertion must have `client_assertion_type` `urn:ietf:params:oauth:client-assertion-type:jwt-bearer`, `iss` and `sub` equal to the `client_id`, an `aud` that is the token endpoint URL or the issuer, an `exp` at most 5 minutes ahead, no `iat` or `nbf` in the future (60 seconds of clock skew), and a `jti`, which is accepted once per client until the assertion expires (in Redis when configured, otherwise in the new `client_assertion_jtis` table). Signed with RS256, PS256 or ES256; `none` and HMAC algorithms are refused.
  - Every failure answers `401 invalid_client` "Invalid client assertion"; the reason is logged as a warning without the assertion, and `client_assertion` is redacted from request logs. An assertion together with a secret or HTTP Basic is `400 invalid_request`.
  - Discovery lists `private_key_jwt` in `token_endpoint_auth_methods_supported`, and now also publishes `introspection_endpoint_auth_methods_supported`, `revocation_endpoint_auth_methods_supported` and the three `*_auth_signing_alg_values_supported`.
  - In the admin API, the admin console (a **Client Authentication** card on the client page), realm export and import, and the Keycloak importer, which maps _Signed JWT_ clients (`clientAuthenticatorType: client-jwt`) with their JWKS URL, JWKS or certificate. `client_secret_jwt` is not supported: client secrets are stored only as hashes, so an HMAC signed with one cannot be verified; Keycloak clients using it are imported with their secret and reported.

  A database migration adds the method, the `jwks` and `jwks_uri` client columns and the `client_assertion_jtis` table; existing clients are unchanged. See [private_key_jwt Client Authentication](https://docs.idenplane.com/guides/private-key-jwt).

## [0.18.0] - 2026-12-01

Sign-in gets harder to abuse and easier to use. The sign-in page can ask for a CAPTCHA after failed attempts, and the forgot-password page can always ask for one. Passkeys are offered in the username field's autofill, and a disabled account can no longer sign in with a passkey. Protocol mappers can add claims to the ID token and the UserInfo response. The admin console can set and change an API key's allowed IP ranges and limits. Continuous verification no longer scores a device that reports nothing as non-compliant. A database migration runs at startup: read _Before you upgrade_.

### Added

- **Passkey autofill on the login page.** With passkeys on for the realm (`webAuthnEnabled`), the username field now lists the user's passkeys in the browser's autofill suggestions (WebAuthn conditional mediation), so signing in with a passkey no longer needs the "Sign in with a passkey" button. Picking one signs in at once.
  - On load, if the browser supports it (`PublicKeyCredential.isConditionalMediationAvailable()`), the page asks for usernameless options (no `allowCredentials`, user verification as the realm requires) and keeps a conditional `navigator.credentials.get()` pending. The assertion goes to the same endpoint as the passkey button and is checked the same way: challenge, origin, RP ID, signature counter, user verification, the account, and the realm's custom flow and the gates that follow a passkey sign-in today.
  - The challenge is single-use, bound to the browser by the existing cookie, and lives 5 minutes as before; the page renews the pending request shortly before it expires. Using the passkey button or submitting the password form aborts the pending request.
  - Both built-in themes (`idenplane` and `midnight`). The script is inline with the page nonce, under the existing CSP. No new text, so nothing to translate. No new setting: autofill follows `webAuthnEnabled`.
  - The verification now also checks the assertion's `userHandle`: when the authenticator sends one, it must be the account that owns the passkey (WebAuthn §7.2), or the sign-in is refused and its challenge spent.

- **CAPTCHA on the sign-in page after failed sign-ins, and on the forgot-password page.** CAPTCHA protected self-registration only. Two new uses share the provider and keys already configured for registration (reCAPTCHA v3 or hCaptcha):
  - **Sign-in (`captchaOnLogin`):** once the client IP, or the account the username names, has `captchaLoginAfterFailures` (default `3`) failed sign-ins within `failureResetTime`, the hosted sign-in page shows the widget and every sign-in from there must solve it. A person who signs in normally never sees it, and no provider is called while it is not required. Failures are the brute-force records (`login_failures`), unknown usernames included for the IP; they are now recorded for the CAPTCHA even in a realm with brute-force protection or the per-IP lockout off. A required CAPTCHA that is missing or wrong gets the same "Invalid credentials" as a wrong password, and is not counted as a failed password: the password is not checked.
  - **Forgot password (`captchaOnResetPassword`, off by default):** the page always shows the widget and the request is refused without a valid token, before the address is looked up.
  - **Fails closed**, like registration: when the provider cannot be reached or the realm's provider settings are incomplete, a sign-in that needs a CAPTCHA, or a password reset request, is refused with a "temporarily unavailable" message.
  - **The password grant** (`grant_type=password`) cannot show a CAPTCHA and is not affected: it stays protected by the per-account and per-IP lockouts. Custom authentication flows bound to the login are not affected either.
  - Both built-in themes render the widget, with the provider's origins added to the page's Content Security Policy only while it is shown. A custom `login.hbs` or `forgot-password.hbs` receives `captcha` like `register.hbs` does.
  - **Defaults:** off in every existing realm. A realm created through the admin API afterwards gets `captchaOnLogin` on when it is created with a complete CAPTCHA provider (provider, site key and secret), off otherwise. `captchaOnResetPassword` is off unless turned on.

  The three settings are in the admin API, the admin console (**Registration Settings → CAPTCHA Protection**), and realm export and import. Turning either one on without a complete provider is refused with `400`, as for registration. See [Self-Registration and CAPTCHA](https://docs.idenplane.com/guides/registration-captcha).

- **Protocol mappers can add their claims to the ID token and the UserInfo response, not only the access token.** Each mapper's `config` now takes Keycloak's switches `access.token.claim`, `id.token.claim` and `userinfo.token.claim` (`true` or `false`, as a boolean or a string; anything else is `400`). A mapper added through the admin API gets `true` for each switch it leaves out, as in the Keycloak admin console, and updating a mapper's config keeps the stored switches it leaves out. The built-in mappers of a new realm go to all three outputs, except `realm roles`, which stays in the access token only, as in Keycloak. Claims only the server sets (`iss`, `sub`, `aud`, `exp`, `nonce`, `auth_time`, `acr`, `at_hash` and the like) cannot be set by a mapper in any of the three. See [Protocol Mappers](https://docs.idenplane.com/configuration/options#protocol-mappers).

  **Upgrading:** nothing changes for mappers you already have. A mapper stored without the switches keeps its claims in the access token only, as before; add `"id.token.claim": "true"` (and, if needed, `"userinfo.token.claim"`) to its config to send them further. The ID token still lives as long as the access token, as in Keycloak.

### Fixed

- **A session whose device reports no posture is no longer scored as non-compliant.** Continuous verification read "no posture reported" (no SDK attestation, which is every plain browser session) as a device without disk encryption: the `device_posture` signal scored 25, and a continuous risk policy on `device_posture` fired for every browser session (the 0.17.0 upgrade note warned about it). A session without a posture report now has its `device_posture` signal marked unknown: it adds no risk points, does not dilute the other signals in the average, and never fires a `device_posture` policy. The risk event's signals show it with `unknown: true` and the reason "Device posture unknown: none reported", and the profile's posture snapshot stays empty instead of a made-up all-`false` one. A device that does report a bad posture (jailbroken, disk not encrypted, screen lock off, antivirus or firewall off, non-compliant) is scored as before. Browser sessions without the SDK now score 0 where they scored 13 from posture alone, so a policy on `device_posture` can be kept for devices that report one.

- **The admin console sets, shows and changes an API key's allowed IP ranges.** The service account form had an "Allowed IPs" field sent as `allowedIps`, a field the API has never had: IP ranges belong to each API key (`requireIpRestriction`, `allowedIpRanges`). With the strict validation the request was refused with 400, so creating a service account failed whenever a range was entered, saving one always failed (the form sent an empty list), and the detail page broke reading `allowedIps` from a response without it. The field is gone from the service account form; the API key form now has **Restrict by IP address** and **Allowed IP ranges** (one IPv4 or IPv6 address or CIDR block per line, checked as you type), and the key list shows each key's ranges, rate limit and quotas.
  - A key's name, scopes, expiry, IP ranges, rate limit and quotas can be changed with the new `PUT /admin/realms/{realm}/service-accounts/{id}/api-keys/{keyId}` (fields left out are kept, `null` clears one) and **Edit** in the console. The secret does not change.
  - `allowedIpRanges` entries are validated: one that is not an IPv4 or IPv6 address or CIDR block is refused with 400, naming its position (the value is not echoed back). It used to be stored and silently match nothing. Ranges are stored trimmed and without repeats.
  - The console showed every active key as "Disabled" (it read a field the API does not return) and showed no secret after **Rotate** (it read the wrong part of the response). Both are fixed; an expired key is shown as "Expired".

- **A failing protocol mapper is logged.** When one mapper threw, the claims of every mapper were left out of the token, without a trace in the log. Now only the failing mapper is left out (with whatever it had written), the others still run, the token is issued as before, and a warning names the mapper, its type, the client and the realm, never a claim value or the user. Mappers that cannot be loaded at all are logged the same way.
- **`prompt=select_account` shows the sign-in page.** The authorization endpoint ignored it and reused the browser's session silently, so the user could not switch accounts. As in Keycloak, which keeps one account per browser, it now shows the sign-in page like `prompt=login`. `none`, `login` and `consent` work as before, and `none` combined with `select_account` is `invalid_request`.
- **A client's `grantTypes` only accepts grant types the server supports.** The admin API stored any string, so a typo such as `client-credentials` was saved and then silently refused at the token endpoint. Creating or updating a client now answers `400` for an entry that is not in the discovery document's `grant_types_supported` (including the device code and API key grants), the `device_code` alias or `urn:ietf:params:oauth:grant-type:mfa-otp`. Clients stored with other entries (an imported `implicit`, say) are read and served as before; only writing such an entry again is refused, so the admin console asks you to remove it when you next save that client's grant types.
- **The admin console builds on Windows and macOS.** `ApiKeyForm.tsx` and `apiKeyForm.ts` sat in the same directory, so on a case-insensitive file system one import could load the other file. The second one is now `apiKeyFormValues.ts`.

### Security

- **A disabled account can no longer sign in with a passkey.** The usernameless passkey sign-in outside a custom flow checked only email verification, so a disabled account with a passkey got a session and an authorization code; it now refuses a disabled account with 403, before the sign-in counts as a use of the passkey, as a custom-flow passkey step already did.

### Before you upgrade

- **CAPTCHA on sign-in and password reset:** a database migration adds three columns to `realms`: `captcha_on_login` and `captcha_on_reset_password` (both `false` for every existing realm) and `captcha_login_after_failures` (`3`). Nothing changes for existing realms until an admin turns them on. A custom `login.hbs` or `forgot-password.hbs` must render the widget (see the guide) before you turn them on, or users who need a CAPTCHA cannot sign in or reset their password.
- **API key IP ranges:** `allowedIpRanges` entries that are not an IPv4 or IPv6 address or CIDR block are now refused with `400` when a key is created or changed. Keys already stored with such entries keep working as before (those entries match nothing).
- **Client grant types:** saving a client whose `grantTypes` lists a grant type the server does not support (for example `implicit`, which some importers stored) is now refused with `400`. Such clients keep working; remove the value before saving them again.

## [0.17.0] - 2026-11-30

Sign-in gets harder to attack and features that did nothing now work. Sign-in through an external OIDC provider uses PKCE and a nonce and verifies the ID token. Passwords can be checked against Have I Been Pwned, and one IP address trying many accounts is locked out. Service account API keys can be exchanged for access tokens. Continuous verification watches new sessions, "remember me" keeps the user signed in, users can sign in with their e-mail address, and the request throttle is shared by all instances through Redis. Database migrations run at startup: read _Before you upgrade_.

### Changed

- **The global request throttle is shared by all instances when Redis is configured.** `THROTTLE_LIMIT` was counted in each process's memory, so with three replicas a client could make three times as many requests, and a restart reset the counts. With `REDIS_URL` set, the counts are now kept in Redis, on the connection the server already has, and the limit holds for all replicas and workers together; it costs one Redis round trip per request. If Redis becomes unreachable, each replica counts in memory until it is back and logs a warning, so requests are not refused because the throttle cannot count them. Without Redis nothing changes: the limit is per container. The server logs at startup which storage it uses.

  **Upgrading:** with `REDIS_URL` set, `THROTTLE_LIMIT` is now per deployment, not per container. If you raised it to allow for N replicas, lower it back to the per-client limit you want. Keep it as it is only if you want N times the capacity.

- **The Python SDK (`idenplane` 0.4.0) needs Python 3.10 or newer.** Python 3.9 reached end of life in October 2025, and the fixed releases of `requests`, `urllib3`, `cryptography` and `pytest` no longer install on it. CI tested 3.9 with older, vulnerable versions of them (11 advisories reported by Scorecard). CI now tests 3.10 and 3.13 with current versions. The SDK code uses the 3.10 syntax (`X | None`, built-in generics), and its version number is read from the package metadata instead of being repeated in four places. Stay on 0.3.0 if you need Python 3.9.

### Added

- **Service account API keys can be used: exchange one for an access token.** Keys could be created, rotated and tracked, but nothing accepted them. A service account now sends its key to its realm's token endpoint with the new extension grant `urn:idenplane:params:oauth:grant-type:api-key` (`api_key=<key>`, optional `scope`) and gets a short-lived access token, which your APIs verify with the realm's JWKS like any other. Admin API access with a key is not part of this.
  - The token is signed with the realm's current key. `sub`, `client_id`, `azp` and `aud` are `service-account:<id>`, `scope` is the key's scopes (a requested `scope` can narrow them, never widen them: `invalid_scope`), and `api_key_id` names the key. It lives for the realm's access token lifespan, never past the key's expiry. No refresh token, no ID token.
  - Refused with `invalid_grant`: an unknown, revoked or expired key, a disabled service account, a key of another realm, an IP address outside the key's allowed ranges (IPv4 and IPv6 CIDR). A used-up rate limit or quota is `invalid_grant` with status 429, `Retry-After` and `X-RateLimit-*` headers.
  - Rate limits and quotas count token requests per UTC minute, day and month: in Redis when it is configured, in each replica's memory otherwise (they were not enforced at all without Redis). The monthly quota now resets every month; it compared the key's lifetime request count.
  - Each exchange is a `CLIENT_LOGIN` (or `CLIENT_LOGIN_ERROR`) login event and updates the key's `lastUsedAt` and `requestCount`. The grant is listed in `grant_types_supported`.
  - `ApiKeyGuard`, which checked an `X-Api-Key` header but guarded no route, is removed; its checks moved to `ServiceAccountsService.authorizeApiKey`.

  See the new guide, [Service Account API Keys](https://docs.idenplane.com/guides/service-account-api-keys).

- **Sign in with the account's e-mail address.** The login page, the password grant, the device verification page and the admin console looked accounts up by username only. They now also accept the e-mail address:
  - the username is tried first;
  - an identifier with an `@` that is nobody's username is matched against e-mail addresses, without case, and only when exactly one account of the realm has that address;
  - an LDAP-backed account found by its address is checked against the directory with its username.

  The username field is labelled "Username or email" in both themes and all ten languages.

- **Refuse breached passwords (Have I Been Pwned).** A new realm setting, `passwordBreachCheck` (off by default), checks every new password against the Pwned Passwords breach list: registration, reset by email, the account console, the expired-password page, an admin setting it, and SCIM. `passwordBreachMinCount` (default `1`) sets how many times a password must appear in the list to be refused.
  - Only the first 5 hex characters of the password's SHA-1 are sent to `api.pwnedpasswords.com` (k-anonymity, with response padding); the match is done locally. Neither the password nor its full hash is sent or logged.
  - **Fail-open:** when the service cannot be reached within 3 seconds or answers with an error, the password is accepted and a warning is logged. An outage of the service never blocks registrations or resets.
  - **Self-hosted mirror:** `PWNED_PASSWORDS_API_URL` (default `https://api.pwnedpasswords.com`) points the check at a mirror. It must be `https` (plain `http` only on localhost); an invalid value stops the server at startup. A configured mirror may be on a private network: private and loopback addresses are allowed for that URL only, never link-local or cloud-metadata ones.
- **Per-IP lockout against password spraying.** The account lockout counts failures per account, so one client trying a common password against many usernames was only held back by the request rate limits. Failed sign-ins are now also counted per client IP across all usernames of the realm, unknown ones included. `ipLockoutMaxFailures` (default `50`) failures within `ipLockoutWindow` (default `900` seconds) block sign-in from that IP for `ipLockoutDuration` (default `900` seconds) on the login page, the password grant, device approval and the admin console.
  - No account is locked, and a blocked attempt gets the usual "Invalid credentials" answer, so nothing is revealed about accounts. Each block is logged at `warn` level.
  - It is part of brute-force protection and can be turned off with `ipLockoutEnabled`. It is on for new realms; **realms that exist at the upgrade have it off**, like every new security default, until an admin turns it on.
  - State is kept in the database with the account failures, so it holds across replicas.
  - Admins see the blocked IPs on the realm dashboard (**Blocked IP Addresses**) and can lift a block early (`GET .../brute-force/blocked-ips`, `POST .../brute-force/blocked-ips/{ip}/unblock`). Unblocking needs a recent second factor, like unlocking a user, and is logged and recorded as an admin event.

  All six settings are in the admin API, the admin console (realm security settings), and realm export and import.

### Fixed

- **Continuous verification watches sessions.** The scheduler re-evaluates only sessions that have a risk profile, and nothing created one: the admin endpoint that evaluates a session (`POST /admin/realms/{realm}/session-risk/{sessionId}/evaluate`) answered 404 for a session without a profile. So no session was ever re-evaluated, stepped up or ended for risk. Now:
  - **Every new OAuth session gets a profile** in a realm with adaptive authentication on (`adaptiveAuthEnabled`), whichever way the user signed in (password, second factor, passkey, magic link, external identity provider, device code). The scheduler evaluates it at its next run (every 5 minutes), then on its own schedule. The profile is created after the session is written and the sign-in does not wait for it; if it cannot be created, the sign-in still succeeds and a warning is logged. Turning adaptive authentication off stops the re-evaluation of the realm's sessions.
  - **The evaluate endpoint creates a missing profile** and answers 404 only for a session that is not in the realm.
  - **The scheduled evaluation scores VPN, proxy, Tor and hosting addresses.** It had them hard-coded to `false`. It now uses the session's network context (the same geo-IP lookup as the session's network-context records), captured at sign-in and reused, so the address is not sent to the geo-IP provider again on every run. These flags come from `ip-api`/`ip-api-pro`; MaxMind databases and `GEOIP_PROVIDER=none` do not have them.
  - **Risk events, step-up announcements and termination e-mails are filed under the session's realm.** They read the realm from the session row, which the token endpoint leaves empty, so the events were invisible on the realm's risk dashboard and the termination e-mail was never sent.

- **Rotating an API key keeps its restrictions.** The new key got the old key's scopes and expiry but not its IP ranges, rate limit or quotas, so a rotation silently lifted them. It now copies all of them.

- **OAuth sessions record their realm and client.** `sessions.realm_id` and `sessions.client_id` were added for continuous verification, but no grant wrote them: every session had an empty realm and no client. Every token grant that creates a session (authorization code, password, MFA, device code) now records the realm and the OAuth `client_id` it was issued to, and an impersonation session records its realm. A migration fills in the existing sessions: the realm from the session's user, and the client from its refresh tokens where they name exactly one client. Sessions whose tokens name no client (issued before refresh tokens recorded one) keep an empty client. The admin session lists, sign-out, back-channel logout, session clean-up and statistics never read these columns (they go by the user's realm and the refresh tokens' clients), so they were not affected. Continuous verification read them: its risk events and the step-up and termination audit events were filed under an empty realm, so they did not show on the realm's risk dashboard, and the termination e-mail was never sent.

- **"Remember me" keeps the user signed in.** Ticking "remember me" on the login page gave the SSO cookie a 30-day `Max-Age`, but the session behind it still expired after `refreshTokenLifespan` (30 minutes by default). After that the browser sent a cookie for a session that no longer existed, and the user had to sign in again. A remembered session now has its own lifetime, set by two realm settings with Keycloak's names:
  - `ssoSessionMaxLifespanRememberMe`: how long a remembered session lives, in seconds, and its cookie with it. Default `2592000` (30 days), never less than `refreshTokenLifespan`. `0` turns remember-me off: the session lasts as without it, and the cookie ends with the browser session.
  - `ssoSessionIdleTimeoutRememberMe`: the idle timeout of a remembered session. `0` (the default) means `ssoSessionIdleTimeout` applies, as in Keycloak.

  Both are in the admin API, the admin console (realm token settings), realm export and import, and the Keycloak importer. They apply to the browser SSO session only. OAuth sessions and refresh tokens keep their lifetimes and idle timeout.

### Security

- **Sign-in through an external OIDC or OAuth 2.0 provider uses PKCE, a nonce and a verified ID token.** The broker exchanged the provider's code without PKCE, sent no nonce and never looked at the ID token, so a code taken from the callback could be redeemed by someone else. Now:
  - **PKCE (S256)** is used on every `oidc` and `oauth2` provider, with the verifier kept encrypted in the signed state.
  - **A nonce** is sent to every `oidc` provider.
  - **The ID token is checked** when the provider has a `jwksUrl` and an `issuer`: the signature with its published keys, the issuer, the audience and `azp`, the expiry, and the nonce.
  - **The userinfo answer** must be about the same `sub` as the ID token.

### Before you upgrade

- **OIDC identity providers:** set `jwksUrl` and `issuer` on each one. Without them its ID token is not verified; it signs in from userinfo as before. With them, a provider whose `defaultScopes` include `openid` must return an ID token. A sign-in started before the upgrade and finished after it (within 10 minutes) completes without PKCE.
- **Remember me:** a database migration adds three columns: `realms.sso_session_max_lifespan_remember_me`, `realms.sso_session_idle_timeout_remember_me` and `login_sessions.remember_me`. Sessions created before the upgrade are not remembered and end at their old expiry. A sign-in with "remember me" after the upgrade really lasts 30 days by default, where before it lasted `refreshTokenLifespan`. A realm that does not want that sets `ssoSessionMaxLifespanRememberMe` to `0`.
- **Continuous verification starts running.** In a realm with adaptive authentication on, sessions signed in after the upgrade are re-evaluated: first within 5 minutes, then every 5 to 60 minutes depending on their risk. One whose score reaches `riskThresholdStepUp` (50 by default) must step up at its next authorization request, and one that reaches `riskThresholdBlock` (80 by default) is ended. The built-in signals alone rarely get there (they are averaged), so check the realm's continuous risk policies, whose scores are added: a policy on `device_posture` fires for every session whose device reports no posture (no disk encryption is known), which is every browser session without the SDK. Sessions from before the upgrade are not watched until the user signs in again or an admin evaluates them. No migration.
- **Breached passwords and per-IP lockout:** a database migration adds six columns to `realms` and an index on `login_failures` (realm, IP address, time). The breach check is off in every realm until an admin turns it on; when it is on, the server must reach `api.pwnedpasswords.com` over HTTPS, or set `PWNED_PASSWORDS_API_URL` to a mirror. The per-IP lockout is off in the realms that exist at the upgrade and on in new ones.
- **Request throttle with Redis:** with `REDIS_URL` set, `THROTTLE_LIMIT` now counts for the whole deployment, not each container. If you raised it to allow for several replicas, lower it back (see _Changed_).
- **Session realm and client:** a database migration fills in `sessions.realm_id` and `sessions.client_id` for the existing sessions (two `UPDATE`s over `sessions`, joined to `users` and `refresh_tokens`). No columns change.

## [0.16.0] - 2026-11-29

Features that were built but never ran now run: login events reach webhooks, plugins and audit streams; scheduled account deletions are carried out; and the login risk score can reach the step-up and block thresholds. Security fixes bind a device code to its client, accept only real logout tokens at the back-channel logout endpoint, install plugins disabled, and keep webhooks and syslog streams away from cloud-metadata addresses. Geo-IP can come from local MaxMind databases. A database migration runs at startup, and risk-based authentication starts acting: read _Before you upgrade_.

### Added

- **Geo-IP from local MaxMind databases, with no third party.** `GEOIP_PROVIDER=maxmind` reads a GeoLite2 or GeoIP2 City database (`GEOIP_MAXMIND_CITY_DB`), and optionally an ASN database (`GEOIP_MAXMIND_ASN_DB`), on the server itself. Impossible travel, network context and sign-in locations get country, city, coordinates and network, and the user's address is sent nowhere. GeoLite2 is free with a MaxMind account; `geoipupdate` keeps the files current, and a replaced file is picked up without a restart. The databases have no VPN, proxy, Tor or hosting data, so those signals stay unknown with this provider. `none` stays the default.

### Fixed

- **Login events reach webhooks, plugins and audit streams.** `EventsService` took the webhook and plugin services as constructor parameters typed with `import type`, which leaves Nest no class to inject, so both were always missing:
  - a webhook subscribed to a `user.*` event (`user.login`, `user.login_error`, ...) received nothing;
  - an event-listener plugin was never called.

  Both now get every login event of a realm with events on. **Audit log streams** were not connected to anything; they now get every login event and every admin event that is recorded, with the admin event's representation redacted as in the database.

- **A scheduled account deletion is carried out.** A user who asked to delete their account got a deletion scheduled after the grace period, but nothing ran it. A job now deletes the accounts that are due every 15 minutes, on one instance, each deletion claimed once.
- **The login risk score reaches the step-up and block thresholds.** It was a weighted mean over all signals, so the ones that did not fire pulled it down: with every signal firing it came to about 27, under the default step-up threshold of 50. It is now the points of the signals that fired, added and capped at 100. For example, impossible travel (40) plus a new country (30) is 70, which means step-up.
- **Behavioural biometrics reads the SDK's fields as the SDK documents them.** The server took a typing sample's `burstLength` as a character count. The SDK documents it as the burst's duration in milliseconds, with `eventCount` as the number of key presses. Typing speed (0.15.0) was therefore worked out from the wrong numbers. Now `burstLength` is the duration, `eventCount` is the characters, and `latency` estimates the count when `eventCount` is missing. The API reference describes each field.
- **The typing error rate is recorded and compared with the user's own.** `hasErrors` was dropped when `false` and never stored when `true`, and every user's usual error rate was a constant 0, so the error signal could not work. Now:
  - samples store the errors they report;
  - each user's profile keeps their usual error rate;
  - a rate counts as elevated when it is at least double the usual one and at least 5 points above it, so a single typo is not an anomaly;
  - samples that did not report errors, and profiles built before this release, are not compared.
- **The SDK's pointer `variance` is no longer stored as `acceleration`**, a different quantity. The server works out pointer variance from the velocities itself.

### Removed

- **`SESSION_STORE` and the Redis session store.** `RedisSessionService` was not registered in any module, so `SESSION_STORE=redis` never did anything: sessions have always been stored in PostgreSQL. The class is removed. The docs, compose files and Helm values no longer tell you to set the variable. The Helm chart still accepts the key, so existing values files validate.

### Documentation

- **The README says what the server does.** It now says:
  - users can sign in through upstream SAML identity providers;
  - MFA includes SMS codes and WebAuthn;
  - LDAP sync is on demand only;
  - organization SSO connections are not yet used at sign-in;
  - API keys are not accepted by any endpoint yet;
  - two things are per instance: the global throttle, and themes and backups on the local disk.

### Security

- **A device code is redeemed only by the client it was issued to.** The device grant checked only that the code belonged to the realm. Another client of the realm with the device grant, holding a leaked `device_code`, could take the user's tokens (RFC 8628 §3.4). It now gets `invalid_grant`.
- **The inbound back-channel logout endpoint accepts only real logout tokens.** `POST /realms/{realm}/protocol/openid-connect/logout/backchannel` checked the realm's signature and the event. It now also requires:
  - `typ: logout+jwt`;
  - this realm as the issuer;
  - an audience that is one of its clients;
  - a `jti` and an `exp`, and no `nonce`.

  Each `jti` is accepted once, so a client that received a logout token cannot replay it here.

- **Plugins are installed disabled, and a changed plugin file is not trusted.** A plugin runs in the server process with the database client:
  - a newly discovered plugin is recorded **disabled** until an admin enables it (`POST /admin/plugins/{name}/enable`), and enabling records its file as the trusted one;
  - a plugin whose file no longer matches the one an admin enabled is disabled, with an error in the log, where before there was only a warning;
  - a version bump no longer replaces the trusted hash silently.
- **A new installation's `master` realm does not allow self-registration.** Every realm was created with `registrationAllowed` on, the admin realm included, so anyone could open `/realms/master/register` and create an account there. That account gets no admin access, because the console needs an admin role, but the admin realm has no use for visitors' accounts. Existing installations keep their setting: turn it off under **Realm settings → Registration** for `master` (auth.idenplane.com already has). Other realms still default to on.
- **`prisma/seed.ts` refuses to run with `NODE_ENV=production`.** It loads development sample data, including the user `testuser` with the password `password123`. The docs said not to run it on a production database; now it stops before connecting.
- **`WEBHOOK_ALLOW_PRIVATE_TARGETS=true` no longer opens cloud-metadata addresses.** The option lets webhooks, HTTP audit streams, identity providers and SAML metadata reach private and loopback addresses, for receivers on your own network. It also let them reach link-local and instance-metadata addresses such as `169.254.169.254`, which hand out the host's cloud credentials (AWS, GCP, Azure, DigitalOcean and others). Those stay refused now, with or without the option, both when a URL is saved and on every delivery and redirect. A name that resolves to a metadata address and an internal one is connected to the internal one.
- **Syslog audit streams get the same address checks as HTTP ones.** A realm admin sets the syslog host, and events were sent there over UDP or TCP with no check at all, to `localhost` when the host was empty. Now:
  - the host must be a public address, or a private one with `WEBHOOK_ALLOW_PRIVATE_TARGETS=true`, and never a link-local or metadata one, both when the stream is saved and on every send;
  - the name is resolved once per send, and the packet goes to that validated address;
  - a stream without a host sends nothing.

### Before you upgrade

- **Plugins:** a plugin discovered for the first time after the upgrade starts disabled; enable it in the console or with `POST /admin/plugins/{name}/enable`. A plugin already installed and enabled keeps running as long as its file is unchanged. If you replaced a plugin's file, enable it again after the upgrade to approve the new file.
- **A database migration runs at startup.** It adds two nullable columns, `behavioral_samples.error_count` and `behavioral_biometric_profiles.avg_error_rate`. No existing data changes.
- **Clients that send behavioural samples:** send `burstLength` as the burst's duration in milliseconds and `eventCount` as its key presses, as the SDK documents them. Send `hasErrors` only when errors are tracked: an omitted value is unknown, not error-free.
- **Risk-based authentication starts acting.** A realm with risk assessment on now gets step-up and blocks at its thresholds (50 and 80 by default), which the old score never reached. Check `riskThresholdStepUp` and `riskThresholdBlock` before upgrading.
- **Webhooks and audit streams get more events.** A webhook subscribed to `user.*` events, and every enabled audit stream, start receiving events after the upgrade.
- **Account deletions that were due are carried out** within 15 minutes of the upgrade, oldest first.
- **A syslog audit stream that sends to your own network** (a private or loopback address, the usual place for a SIEM) needs `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` from now on, as HTTP streams and webhooks already did. Without it, its events are not sent, and each refused send is logged as a warning.

## [0.15.0] - 2026-11-29

A realm's signing key can now be rotated, and a leaked one replaced at once. Three security fixes came from new tests: e-mail verification no longer bypasses admin approval, the e-mail domain allow-list can no longer be bypassed, and public addresses in 172.2x.x.x are no longer treated as private. The Terraform provider works end to end, Helm upgrades without an outage, and the SDKs install as documented. A database migration runs at startup: read _Before you upgrade_.

### Added

- **A realm's signing key can be rotated, and a leaked one replaced at once.** Each realm signed everything with one RSA key, made with the realm. Nothing could replace it, so a key that leaked (from a database dump or a backup) could sign tokens for any user of the realm for as long as the realm existed. Now:
  - `POST /admin/realms/{realm}/keys/rotate` adds a new key, which signs every access token, ID token, logout token and SAML response from then on.
  - The previous key stays published in the JWKS and the SAML metadata, so tokens it signed keep working until an admin retires it with `DELETE /admin/realms/{realm}/keys/{kid}`.
  - `{"retirePrevious": true}` retires every other key in the same step: everything they signed stops verifying, and users sign in again.
  - `GET /admin/realms/{realm}/keys` lists the published keys.
  - Rotating and retiring need `super-admin`, are written to the server log, and are recorded as admin events when the realm records them. The console has them under **Realm settings → Signing keys**.
- **Client roles can be read, renamed and deleted one at a time.** The Admin API added `GET`, `PUT`, `PATCH` and `DELETE /admin/realms/{realm}/clients/{clientId}/roles/{roleName}`, as realm roles already had. Creating a client role whose name the client already has now answers 409 instead of 500.

### Changed

- **Terraform provider: the documented example applies, plans clean, imports and destroys.** Before, `terraform apply` of `examples/complete` failed on its first resource. 51 of the provider's 108 API calls had no matching server route, and the resources that did reach the server wrote back values Terraform rejects. Tested against a running server: apply, plan (no changes), change in place, `terraform import` of every resource type, then destroy.
  - **Realm, client, user, group:** attributes the server gives a default (password policy, lockout, rate limits, themes, locales, client lists, user names, group description and so on) are now Optional and Computed. Leaving one out no longer fails the apply with "inconsistent result after apply". Removing one from the configuration keeps the stored value.
  - **Client:** `client_type` takes `confidential` or `public` in either case (the server only took upper case). `realm_id` stays the realm's name (it was replaced with the realm UUID, which broke every later read). The issued `client_secret` survives updates.
  - **User:** setting `password` works (it sent a Keycloak-shaped body the server refused), and the password stays in state.
  - **Role:** a client role can be changed and deleted (the endpoints above). A realm role is no longer replaced on every plan. Leaving `description` out no longer fails the apply, and removing it clears it. `client_role` is now true for a client role.
  - **Import:** `idenplane_client`, `idenplane_user`, `idenplane_group` and `idenplane_role` imports wrote the whole import ID into `client_id`, `id` or `name`. They now import correctly.
  - `idenplane_identity_provider` now uses the server's fields: `provider_type` (`oidc`, `oauth2` or `saml`), `client_id`, `client_secret`, `authorization_url`, `token_url`, `userinfo_url`, `jwks_url`, `issuer`, `default_scopes`, `trust_email`, `link_only`, `sync_user_profile`, and a `saml` block. `saml_sp` gives the endpoints to enter at a SAML identity provider. The old Keycloak-style fields (`provider_id`, `sync_mode`, `store_token`, the broker login flows and so on) are gone: the server never had them. `client_secret` is stored encrypted and never read back, so Terraform cannot see a change made in the console. The data source follows the same shape.
  - `idenplane_auth_flow` (resource and data source) is removed. The server has no authentication flow API.
  - `idenplane_user_federation` calls `/user-federation`. It called `/user-federations`, which does not exist.
  - The client package's group membership, group role, service-account, secret regeneration, invitation and domain verification calls use the server's paths.
  - The provider waits and retries when the admin API answers 429 (rate limited), so a large apply slows down instead of failing.
  - An API error shows every validation message the server sent, not just "Bad Request".

- **A token is verified with the published key its `kid` names**, not only the newest key. This applies to userinfo, introspection, revocation, RP-initiated and back-channel logout, the admin console and the realtime session channel, and broker state. A `kid` the realm does not publish is refused. A token without a `kid` is still checked against the current key, as before. The JWKS lists the current key first. The SAML metadata has one `KeyDescriptor` per published key.

- **Helm: `values.production.yaml` upgrades without an outage.** It ran 3 to 10 replicas but replaced them with `Recreate`, so every `helm upgrade` stopped all of them first. It now uses `RollingUpdate` (`maxUnavailable: 0`, `maxSurge: 1`). The default values keep `Recreate`. `--set strategy.type=Recreate` now works over a values file that sets `rollingUpdate`: the chart leaves `rollingUpdate` out for it, where Kubernetes used to refuse the Deployment.
- **Helm: a stopping pod finishes the requests it is sent.** It waits `preStopSleepSeconds` (10) before Idenplane is signalled, so the Service stops routing to it first, and `terminationGracePeriodSeconds` is 40. Measured on kind with the production values, two rolling upgrades (6 pods replaced) under constant traffic: without the wait, 6 requests failed to connect at 5 requests a second and 1 at 1 a second; with it, none.
- **Helm: pods no longer get a Kubernetes API token.** `serviceAccount.automount` defaults to `false`, and the Deployment sets `automountServiceAccountToken` itself, so it also covers a ServiceAccount the chart does not create. Idenplane never calls the Kubernetes API.

### Fixed

- **The setup wizard's "Test Authentication" step signs in for real.** It posted to `/api/realms/master/auth/login`, which does not exist, and reported success when the request failed. It now signs in through `POST /admin/auth/login` like the login page, without touching the session of the admin running the wizard, and revokes the test session at once. A wrong password, a lock-out or an unreachable server is reported as such.
- **The Theme Builder is hidden while it is unfinished.** It edited a placeholder theme (`demo-theme-id`) rather than the realm's, and its image upload only previewed in the browser. It is now left out of the console's menu and routes unless the console is built with `VITE_THEME_BUILDER=true`. Realms choose their theme on the realm's **Theme** tab, and themes are managed through `/admin/realms/{realm}/themes`.
- **`docker-compose.dev.yml` starts.** Its bind mount of the checkout hid the image's built `dist/`, so the app restarted in a loop with `MODULE_NOT_FOUND`. It now runs the image's build stage with `nest start --watch`, so it is the hot-reload setup it was meant to be. The app port is published on `127.0.0.1` only, not every interface, and the default admin API key no longer looks like a production value.
- **`docker-compose.cluster.yml` starts.** Both instances exited at once because `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT` were not passed, so nginx answered 502. They are now required, like in `docker-compose.yml`. The file also adds Redis (shared sessions and caches), `TRUSTED_PROXIES` for nginx and restart policies. The database and the instances are published on `127.0.0.1` only (Postgres was on `0.0.0.0:5432`), and nginx waits for both instances to be healthy.
- **The Swift SDK can be installed with Swift Package Manager.** The README told apps to add `https://github.com/idenplane/idenplane` from `1.0.0`. Swift Package Manager only reads a `Package.swift` at the root of a repository, and the repository has no 1.x tag, so it could not resolve. A `Package.swift` at the root now points at `packages/idenplane-ios`. Versions are the release tags, from `v0.15.0`.
- **The Go SDK gets a version with every release.** `go get` found no version, only the latest commit of the default branch, because Go looks for tags named `packages/idenplane-go/vX.Y.Z` and none existed. `tag-go-sdk.yml` now adds that tag whenever a release is tagged, so `@v0.15.0` is the SDK released with Idenplane 0.15.0.
- **The Python SDK is tested in CI and published by a workflow.** Its 126 tests never ran in CI. They now run on Python 3.9 and 3.13. `publish-python.yml` publishes `idenplane` to PyPI from a `py-v*` tag with trusted publishing. 0.3.0 was uploaded by hand.
- **The Next.js quickstart uses `idenplane-nextjs` 2.x.** It was still on 1.0.2, which belongs to the release line whose `withAuth` accepted ID tokens and tokens issued to other clients.

- **Continuous verification scores what it measures.**
  - A risk policy whose condition names a signal (`{"signal": "network_context"}`) fired on every evaluation, triggered or not, so its score was added to every session. It now fires only when that signal is triggered.
  - Typing speed was the mean burst length divided by 60, compared with a baseline in characters per minute, so users typing at their usual rate were flagged. Speed is now characters over the time taken. That time was never stored: the SDK's `latency` (the mean time between key presses) was passed on as the whole burst's duration, then dropped. Samples now store the burst's duration (`burstLength` × `latency`). Samples recorded before the upgrade have none and are not counted, so typing speed is compared again once a user has a baseline built from new samples.
  - A device marked non-compliant stayed non-compliant after it was fixed: the stored verdict was read back as an input. The verdict is now worked out from the device's reported state alone.
  - Moving to another country within a session was never detected: the previous network record was read after the new one was written, so the new record was compared with itself.
  - Two sign-ins far apart at the same moment were not flagged as impossible travel (zero elapsed time counted as 0 km/h). The elapsed time now counts as at least a minute.
  - A typing anomaly was reported with no reason, and an elevated typing error rate was also reported as a typing-speed deviation.
  - `POST /admin/realms/{realm}/continuous-verification/behavioral/samples` without `samples` answers 400, not 500.
  - Renaming a continuous risk policy to a name already in use answers 409. Before, it failed with a 500 or, for realm-wide policies, created a duplicate name.
- **`POST /realms/{realm}/registration/register` reports `emailSent: false` when no verification e-mail went out** (no SMTP configured), instead of `true`.

### Security

- **Verifying an e-mail address no longer bypasses admin approval.** In a realm with `registrationApprovalRequired`, a self-registered user is created disabled until an admin approves them. Clicking their own verification link enabled the account and sent `user.approved`, with no admin involved. It also re-enabled an account an admin had disabled, if its owner still held a valid verification link. Verification now only marks the address verified; only `approveRegistration` enables a pending user.
- **The e-mail domain allow-list could be bypassed.** The domain was read as the text after the _first_ `@`. `"a@corp.test@"@evil.test` is a valid address delivered to `evil.test`, but was accepted as `corp.test` by `allowedEmailDomains`, in both the registration API and the registration page. The domain is now the text after the last `@`. The same fix is applied to matching organizations by verified domain.
- **Some public IP addresses were treated as private.** The private-address check matched every address starting with `172.2`, so 172.2.x.x and 172.200–255.x.x (172.217.x.x is Google's) were never looked up, and were scored as trusted by continuous verification and impossible-travel detection. It now checks the real ranges (172.16.0.0/12 and the other non-routable IPv4 and IPv6 ranges).

### Before you upgrade

- **Pending registrations need an admin, even after the user verifies their e-mail.** In realms with `registrationApprovalRequired`, users who verified their address were enabled by that alone. They now stay pending until approved (console, or `POST /realms/{realm}/registration/approve/{userId}`). Accounts already enabled that way are not changed.
- **Helm with `values.production.yaml`, upgrading from a release before 0.8.0:** add `--set strategy.type=Recreate`. Old pods cannot read the secrets 0.8.0 encrypts.
- **Helm, a sidecar that calls the Kubernetes API:** set `serviceAccount.automount=true`.
- **A database migration runs at startup.** It adds the nullable column `behavioral_samples.duration_ms`. No existing data changes. There is no new setting, and a realm keeps its one key until an admin rotates it.
- **Terraform:** rewrite an `idenplane_identity_provider` with the new fields, and remove any `idenplane_auth_flow`. Neither could apply before. After `terraform import`, the first apply sets the write-only values again (`client_secret`, `password`, `bind_credential`), since they cannot be read back. A realm with password history refuses a user's current password: give a new one.
- **Before your first rotation**, check that no relying party has the realm's public key or SAML certificate pinned in its own configuration instead of reading the JWKS or metadata. Such a party refuses everything the new key signs, so give it the new key before retiring the old one.

## [0.14.2] - 2026-11-28

Four security fixes. Each one changes behaviour that a deployment may rely on: read _Before you upgrade_.

### Security

- **A client can no longer choose the IP address it is rate-limited, audited and risk-scored by.** Behind a trusted proxy, the client address was the _leftmost_ `X-Forwarded-For` entry. That is the part the client writes itself, since a proxy appends what it saw on the right. With `TRUSTED_PROXIES=*` the same applied to `req.ip`, which keys the rate limiter, because Express was told to trust every hop. So a request with `X-Forwarded-For: <anything>` was throttled, logged, brute-force-counted and geo-checked as that address. The address is now taken from the right: with a list, every hop inside `TRUSTED_PROXIES` is skipped and the first one outside it is the client; `*` now means one trusted hop, the proxy directly in front of the app, for both `resolveClientIp` and Express (`trust proxy` is `1`, not `true`). `TRUSTED_PROXIES` also matches IPv4-mapped socket addresses (`::ffff:10.0.0.1`), IPv6 entries and CIDR blocks, and the names `loopback`, `linklocal` and `uniquelocal`. Before, IPv4-mapped addresses never matched, so every client behind such a proxy shared one rate-limit bucket.
- **Identity-provider and audit-stream calls can no longer be pointed at internal addresses.** A realm admin sets an external provider's token and userinfo URLs, and an HTTP audit stream's URL. All three were fetched with plain `fetch`, so an admin (or anyone holding an admin session) could point one at `169.254.169.254`, `localhost` or another internal service, and the server would call it: with the provider's client secret in the token request, or with every audit record. They now use the same SSRF-safe client as webhooks, SAML metadata and back-channel logout. Private, loopback, link-local and metadata addresses are refused, the validated address is pinned so a DNS change between check and connect can't redirect it, and redirects are re-validated. Audit streams still never follow a redirect. A refused provider call fails the login like any provider failure, and says why in the server log.
- **Users' IP addresses are no longer sent to a third party, in clear text, by default.** Impossible-travel checks, continuous verification's network context and sign-in location lookups sent each user's IP to `http://ip-api.com`. That is a plain-HTTP endpoint, so anyone on the path could read the address and alter the answer that feeds risk scores. It was also a transfer of personal data the operator never chose. Geo-IP lookups are now off unless `GEOIP_PROVIDER` is set: `ip-api-pro` (`https://pro.ip-api.com` with `GEOIP_API_KEY`, over TLS) or `ip-api` (the free endpoint, still plain HTTP, only if you choose it).
- **A production server no longer publishes its full API map to anyone.** Swagger UI (`/api`) and the OpenAPI document (`/api-json`) were served without authentication on every server. They list every endpoint, parameter and auth scheme. They are now off in production (`NODE_ENV=production`, which the Docker image sets) unless `SWAGGER_ENABLED=true`, and stay on outside production. `SWAGGER_ENABLED=false` turns them off anywhere.

### Before you upgrade

- **With `TRUSTED_PROXIES=*` behind more than one proxy** (for example a CDN in front of your load balancer), the client address is now the last proxy's view: the hop before it. List your proxies in `TRUSTED_PROXIES` instead. With a single proxy, which is what the bundled compose files run, nothing changes except that the header can no longer be forged.
- **An external identity provider or HTTP audit stream on your own network** (a private or loopback address) is now refused. Set `WEBHOOK_ALLOW_PRIVATE_TARGETS=true`, the setting webhooks already use, to allow private targets. That setting allows every address, cloud-metadata ones included, so only set it where the server cannot reach such an address.
- **Geo signals stop until you choose a provider.** With `GEOIP_PROVIDER` unset, impossible-travel and network-context checks have no location data, so they no longer raise their signals, and sign-in locations show as unknown. To keep them, set `GEOIP_PROVIDER=ip-api-pro` with `GEOIP_API_KEY`, or `GEOIP_PROVIDER=ip-api` to keep the previous plain-HTTP behaviour.
- **If something reads `/api` or `/api-json` from a production server** (a client generator, an API diff, a scanner), set `SWAGGER_ENABLED=true`.

## [0.14.1] - 2026-11-21

One fix: a busy server no longer fails its own readiness check. Nothing to do before upgrading; there is no migration and no new setting.

### Fixed

- **A busy server no longer reports itself not ready because its heap passed 300 MB.** `/health/ready` answered 503 whenever the used heap was above a fixed 300 MB, whatever the heap limit of the process. V8 lets the heap grow past that under load when the limit allows it, so a healthy instance under heavy traffic was taken out of rotation by its readiness probe, and its load moved to the other replicas. The check is now relative to the limit the process really has (`--max-old-space-size`, or the default V8 derives from the container's memory): `memory_heap` is `down` only above 90% of it. The response keeps the same shape and still carries no sizes. Found by the DAST scan, where the fuzzed admin writes pushed the heap over 300 MB while the database stayed up.

## [0.14.0] - 2026-11-20

Running Idenplane without a person at the keyboard. A new instance can come up fully set up from configuration, with no setup wizard to click through. One call reports the monthly active users of the whole server. A server that cannot start always says why, as its last log line. Contributions to the server now need a signed Contributor License Agreement.

### Before you upgrade

- **A database migration runs at startup.** It adds the tables `user_monthly_activity` and `usage_tracking`, and fills the first from the login events still kept (successful sign-ins, code and device-code exchanges, refreshes). That reads the retained login events once, so on an instance with many events (a long retention, a busy realm) the migration takes longer. No existing data changes.
- **New setting `USAGE_ACTIVITY_RETENTION_MONTHS`** (default `13`). Monthly activity older than that is deleted every hour. Set `off` to keep every month. A value that is not `1` to `1200` or `off` stops the server at startup, so check it before upgrading if you set it in advance. The Helm chart sets it to `13` (`env.USAGE_ACTIVITY_RETENTION_MONTHS`).

### Added

- **Instance usage: monthly active users for the whole server.** `GET /admin/system/usage` returns, in one call, the monthly active users, user accounts and realms of the instance, in total and per realm, with the server version and the exact month boundaries (UTC). It reports the current month by default, or a past one with `?month=YYYY-MM`, so a month can be billed once it is over. A user is active in a month when they sign in, get OAuth tokens (refreshes included), get a SAML assertion or use a forward-auth protected application in it; service accounts, impersonation and admin console sign-ins do not count. Activity is recorded in its own table, once per user and month, so it does not depend on login events: it counts in realms with events turned off, is not removed by the event retention, and keeps counting users and realms deleted later. Months that started before the upgrade are marked `complete: false`. Token refreshes count, background ones included, so an app that refreshes in the background makes its user active every month it does. Server-wide: the admin API key or a `super-admin`. See the [Instance Usage API](https://docs.idenplane.com/api/usage).
- **Monthly activity is kept for 13 months by default, then deleted.** The table holds only the month, the realm id and the user id, and a deleted user's id stays in it until its months are pruned. `USAGE_ACTIVITY_RETENTION_MONTHS` sets how many whole months before the current one are kept (`1` to `1200`, or `off`); the current and previous months are never deleted. One instance prunes, hourly, in batches of 5000 rows. A pruned month is reported with `period.pruned: true` and `complete: false`, so "no activity" and "deleted" can be told apart, and the report has a new `retention` object (`months`, `oldestMonth`).
- **Unattended bootstrap: a new instance can come up fully set up from configuration.** Set `BOOTSTRAP_FILE` to a mounted JSON document, or `BOOTSTRAP_JSON` to the document itself. At the first start of a fresh instance (setup wizard never completed or skipped, no realm but `master`), the realms it lists are created and the setup wizard is closed, in one transaction under the wizard's own lock. Each realm is a realm export document (version 2), so clients, SMTP, roles, groups, scopes and users are declared the same way an export carries them. Any string may reference a secret as `${env:NAME}`, and a user may carry an `initialPassword`. The whole document is validated first: for example, a confidential client without a secret, a client secret under 32 characters, or a default password is refused, and no value from the document is ever logged. A bootstrap that fails stops the server before it listens and writes nothing, so the instance is never reported ready half-configured; the next start retries from scratch. Replicas and `WEB_CONCURRENCY` workers starting together apply it exactly once. Later starts never apply it again, even if it changed, and an instance that already has realms is left untouched with a warning. The Helm chart exposes it as `bootstrap.*` (rendered into a Secret, or `bootstrap.existingSecret`), with a `helm test` that checks the wizard is closed. A new CI job builds the image and checks the behaviour with plain `docker run`. See [Unattended Bootstrap](https://docs.idenplane.com/deployment/unattended-bootstrap).

### Changed

- **Contributions to the server need a signed Contributor License Agreement.** Idenplane is AGPL-3.0, and the maintainer also offers the server under a commercial license and as a hosted service. Contributors now sign the [CLA](CLA.md), adapted from the Apache Software Foundation's, once, by a comment on their pull request. They keep their copyright and grant the maintainer a license that includes relicensing. The CLA commits the maintainer to keep every contribution he distributes available under the open-source license too. Pull requests that only change the MIT-licensed `packages/` or `terraform-provider-idenplane/` do not need it. A new `license/cla` status (`.github/workflows/cla.yml`) checks every pull request to `dev` and `main` and records signatures in the `cla-signatures` branch. See [CONTRIBUTING.md](CONTRIBUTING.md#contributor-license-agreement). Nothing changes for people who run Idenplane.

### Fixed

- **Helm: `backups.enabled` now mounts the backup volume on its own.** The volume was only mounted when `persistence.enabled` or `volumeMounts` was also set, so upgrade backups were otherwise written to the container filesystem.
- **A server that cannot start now always logs why, as its last log line.** Some startup failures did not reach the log as a log line. This covered unattended bootstrap, the admin seed's `ADMIN_PASSWORD` check, a production start without `WEBHOOK_SECRET_KEY` or `WEBHOOK_ENCRYPTION_SALT`, an unsafe `ADMIN_API_KEY` or client-certificate setting, and an invalid `WEB_CONCURRENCY`. Some were printed as a bare Node.js stack trace on stderr, after the buffered log lines had been flushed. Others went to the console as plain text before the process exited. A log collector (or `docker logs ... | grep`) could therefore miss the reason, or find it in the middle of the startup lines. Every such failure is now logged exactly once, at error level (`"level":50`, `"context":"Startup"`), through the server's own logger and in the same format as every other line, with the reason in `msg` and the error with its cause in `err`. Every pending line is then written out and the process exits with code 1. Nest now logs through that logger from its first line instead of buffering until the application exists. A module that cannot be created is logged once and exits with 1 instead of aborting the process. A healthy start logs the same lines as before. The image check for unattended bootstrap also stops piping `docker logs` into `grep -q`, which failed at random under `pipefail`, and now checks that the reason is the last line, at error level and logged once, for a failed bootstrap and two other startup checks.

## [0.13.1] - 2026-11-20

Security and SMTP fixes following 0.13.0. Upgrade to close the documented DNS-rebinding gap in back-channel logout.

### Before you upgrade

- No new database migrations or configuration changes are required when upgrading from 0.13.0. Private and loopback back-channel logout URLs continue to work.
- `BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL=true` still deliberately permits link-local and metadata destinations; leave it unset unless your deployment requires them.
- The setup wizard now actually sends its SMTP test message. An unreachable or refusing mail server returns `502` instead of a false success.

### Security

- **Back-channel logout pins its connection to the validated IP address.** DNS rebinding can no longer switch a checked hostname to a link-local or cloud-metadata address when the connection opens. Private and loopback relying parties remain supported, redirects are never followed, response bodies are discarded, and the 10-second deadline includes DNS resolution. `BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL=true` remains an explicit override; it does not disable pinning.

### Fixed

- **The setup wizard's SMTP test sends a test email.** **Send Test** in the wizard's email step said "Test email sent successfully!", but `POST /setup-wizard/smtp/test` only checked that a host and port were saved and sent nothing, ignoring the `to` address. It now saves the form, then sends a test message to `to` through the saved SMTP settings. It answers like the realm SMTP test: `400` when nothing is saved, and `502` with a short reason when the server refuses the message or cannot be reached. The server's own reply is logged, not returned.

### Changed

- **The npm packages are published with npm trusted publishing only.** The publish workflows no longer pass the `NPM_TOKEN` fallback, so every release is published through the workflow's GitHub OIDC identity, with provenance. They also use the npm that Node 24 bundles instead of installing an unpinned one. Patch releases `idenplane-sdk` 2.0.1, `idenplane-angular` 2.0.1, `idenplane-nextjs` 2.0.1, `idenplane-vue` 1.1.1, `idenplane-mcp` 0.1.1 and `idenplane-cli` 1.1.1 are the first published this way; `idenplane-mcp` 0.1.1 also carries its dependency updates since 0.1.0 (zod 4 among them) and reports its real version to MCP clients instead of a hard-coded `0.1.0`.

## [0.13.0] - 2026-11-18

Sign in through SAML, and finishing what 0.12.0 started. Users can now sign in through a SAML 2.0 identity provider (Entra ID, Okta, ADFS, Google Workspace, Keycloak). Ending a session now tells the apps through OpenID Connect Back-Channel Logout, wherever the session ends. SCIM covers what Entra ID and Okta send, passwords included, and an admin's MFA reset now removes passkeys too. Authentik has a migration guide and a CLI command.

### Before you upgrade

- **Database migrations run at startup.** They add `password_histories.password_algorithm`, `users.scim_external_id`, `users.scim_profile` and `groups.scim_external_id` (all nullable, with an index on each `externalId` column), and the tables `saml_broker_requests` and `saml_broker_assertion_ids`. Two rewrite identity provider types stored as a supported type in another case (`OIDC`, `OAuth2`, `SAML`) to `oidc` / `oauth2` / `saml`. No other existing data changes, and no one is signed out by the upgrade.
- **Check `GET /admin/upgrade/health` after the upgrade** for the new `identity_provider_types` warning: SAML providers stored before 0.13.0 have no SAML configuration yet, and other types the broker does not use are listed (below).
- **Behaviour you may notice:**
  - an admin's full MFA reset (`DELETE .../users/{id}/mfa`) now also removes the user's passkeys, unless `?keepPasskeys=true`;
  - wrong current passwords in the account console now count toward the account lock;
  - apps with a `backchannelLogoutUri` now get a logout token whenever Idenplane ends a session (admin sign-out, password or MFA reset, disabling, session limits, refresh-token reuse, the idle timeout), not only on the user's own sign-out, and only the apps the session was used with; logout tokens carry `typ: logout+jwt`; a `backchannelLogoutUri` on a link-local or cloud-metadata address is refused (`BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL=true` allows link-local);
  - a logout that names only the user (`sub` without `sid`) no longer ends their offline sessions.
- **If you provision users with SCIM** (see _Changed_ below):
  - `PATCH /Groups/{id}` answers `204 No Content` unless the request has an `attributes` or `excludedAttributes` query parameter;
  - `PUT /Users/{id}` clears the stored attributes the body leaves out, and `PUT /Groups/{id}` without `members` leaves the group empty, as RFC 7644 replaces;
  - SCIM `userName`, email and group names are unique case-insensitively, so a create that differs only in case from an existing one is a 409;
  - a password sent through SCIM is now set, checked against the realm's password policy, and signs the user out everywhere.

### Security

- **An admin's "Reset MFA" now removes the user's passkeys too.** `DELETE /admin/realms/{realm}/users/{id}/mfa` removed the authenticator app, the SMS phone and the recovery codes, but left every WebAuthn credential. A passkey signs in on its own, without the password, so a passkey registered by whoever took an account over kept working after the reset meant to recover it. The full reset now removes the user's passkeys as well, and still signs the user out everywhere. Passkeys carry no flag saying whether they are used passwordless or as a step-up, so the reset cannot tell an attacker's from the user's own: an admin who knows they are the user's passes `?keepPasskeys=true` (or ticks **Keep the user's passkeys** in the console), and any other value than `true`/`false` is refused with `400`. New routes list a user's passkeys (`GET .../users/{id}/mfa/passkeys`) and remove one (`DELETE .../users/{id}/mfa/passkeys/{credentialId}`, with the same MFA step-up as the other MFA routes, and signing the user out everywhere). `GET .../mfa/status` also returns `passkeys`, the number of the user's passkeys; `enabled` and `methods` are unchanged. The console's user **Security** tab lists the passkeys with a **Remove** button each, and offers **Reset MFA** for a user whose only credentials are passkeys. A user who signs in with passkeys only cannot sign in after a full reset until an admin sets a password or the user resets it.
- **A migrated user's imported password is now part of the password history.** Password history only held hashes Idenplane wrote itself, so a user imported from Keycloak, Auth0, Authentik or Zitadel (or whose password was set while `passwordHistoryCount` was `0`) could "change" their password to the same one. The user's current password now always counts as used, checked in its own format (Argon2, bcrypt, PBKDF2, and the unlabelled PBKDF2 rows imported before 0.11.0, with the user's `passwordAlgorithm`). When a password is replaced, the old hash is added to the history if it was not there yet, with its algorithm, so it stays refused for the next changes too. Migration: adds the nullable `password_histories.password_algorithm`.
- **Wrong current passwords in the account console now count toward the account lock.** The account console asks for the current password before changing the password, adding or removing an SMS phone, turning off the authenticator app, and requesting or cancelling account deletion. Those checks were only rate-limited per IP, so someone holding a user's session (a shared computer, a stolen cookie) could keep guessing the password from several addresses without ever locking the account. A wrong password there is now a login failure, with the same limits as the sign-in page (`maxLoginFailures` within `failureResetTime` locks the account for `lockoutDuration`, and `permanentLockoutAfter` applies); while the account is locked these forms are refused without checking the password; the right password clears the failures, as a sign-in does. An empty password field is not counted.
- **SCIM sets passwords, with the realm's password policy and the usual sign-out.** SCIM accepted `password` and silently dropped it, so an IdP that synced passwords (Okta's _Sync Password_) left users with no password or an old one. A password sent on `POST /Users`, `PUT /Users/{id}` or `PATCH` (path `password`, the URN-prefixed path, or a path-less `{"password": ...}`) is now checked against the realm's policy and password history, refused with `400 invalidValue` naming the rule (nothing in the request is applied), hashed with Argon2id, and never returned or logged. Setting it is a credential reset, as when an admin sets it: the user's sessions and refresh tokens (offline ones included) and proxy sessions end, brute-force failures are cleared, and the history is updated. Re-sending the user's current password is not a change, so Okta's updates do not sign users out or trip the history check. `ServiceProviderConfig` now reports `changePassword.supported: true`. A user federated from LDAP never gets a local password through SCIM, which would silently move them from LDAP to local password sign-in: a `PATCH` setting their password is refused with `400 mutability` (nothing in the request is applied), and the password in a `PUT` is dropped while the rest applies, so Okta's password-synced profile updates keep working.
- **SCIM `phoneNumbers` are stored apart from the SMS MFA number.** The new SCIM profile keeps phone numbers as provisioning data only; `users.phone_number` (the verified SMS factor) is never written by SCIM. The user's own data export (account console) includes the SCIM `externalId` and profile; realm exports leave them out, since the IdP writes them again on its next sync.
- **Ending a user's sessions now tells the apps (OpenID Connect Back-Channel Logout).** When Idenplane ended sessions itself, clients with a `backchannelLogoutUri` were not told and kept the user signed in: only the user's own sign-out sent logout tokens. Now every OAuth session that ends sends one to each client it was used with: an admin ending one session (`DELETE /admin/realms/{realm}/sessions/{id}`, and continuous verification ending a risky session) or all of a user's (`DELETE /admin/realms/{realm}/users/{id}/sessions`), disabling or deleting a user, SCIM deactivation, every credential change that signs the user out everywhere (a password set, reset or changed, second factors removed), a new sign-in evicting the oldest session at `maxSessionsPerUser`, a reused refresh token ending its session (a sign of token theft, so the app must drop the session too), and an authorization code replayed by its client ending the session issued from it. Offline sessions are included: these sign-outs revoke offline tokens too, so a client holding one is told its session (`sid`) is gone. Sending happens after the sign-out has committed, in the background (10-second timeout, no redirects, at most 8 in flight per server); a client that is slow or down never delays or fails the sign-out, and a failed delivery is logged as a warning, not retried. A browser SSO session ending, and a session reaching its maximum lifetime, send nothing. See the authentication guide, "Back-Channel Logout".
- **The SSO idle timeout now ends idle OAuth sessions and tells their apps.** An OAuth session whose refresh token went unused past `ssoSessionIdleTimeout` could no longer be refreshed but stayed listed, and its clients were not told, until its maximum lifetime. **Idle OAuth sessions are now deleted by the hourly clean-up**, which corrects the 0.12.0 note that such a session "stays listed until its maximum lifetime"; the clean-up also sends its clients a logout token. Offline sessions are still exempt. Only realms with an idle timeout set are affected.
- **Logout tokens are never sent to link-local or cloud-metadata addresses.** A `backchannelLogoutUri` that is, or resolves to, `169.254.0.0/16` (the `169.254.169.254` metadata service), `fe80::/10`, AWS's `fd00:ec2::254`, Alibaba's `100.100.100.200` or Oracle's `192.0.0.192` (also embedded in IPv6) is refused at each delivery and the refusal logged, so a realm admin cannot point Idenplane's POSTs at the cloud credentials endpoint. Private and loopback addresses stay allowed, since an app on the operator's network is a normal back-channel target. `BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL=true` lifts the check. The check is not DNS-pinned (see the threat model).

### Added

- **Upgrade health check 12, `identity_provider_types`.** `GET /admin/upgrade/health` warns about identity providers the broker cannot sign in with, each as `realm/alias (type, enabled|disabled)`. A SAML provider without a valid SAML configuration is listed as needing configuration review: every `saml` row stored before 0.13.0, when Idenplane had no SAML broker, has none, and `samlp` / `adfs` rows (Auth0 exports) also need their type set to `saml`. Any type other than `oidc`, `oauth2` and `saml` is listed as unsupported. An enabled one shows a login button that cannot complete a sign-in. A warning only, it never blocks an upgrade.
- **SCIM `externalId` is stored, returned and filterable** for users and groups (`filter=externalId eq "..."`, case-sensitive as RFC 7643 defines it), so Entra ID and OneLogin can match on it and get it back.
- **SCIM stores and returns the rest of the User schema.** `displayName`, `nickName`, `profileUrl`, `title`, `userType`, `preferredLanguage`, `locale`, `timezone`, `name.formatted`/`middleName`/`honorificPrefix`/`honorificSuffix`, `phoneNumbers`, `addresses` and the enterprise extension (`employeeNumber`, `costCenter`, `organization`, `division`, `department`, `manager`) were accepted and dropped; they are now kept in a per-user SCIM profile and returned, so what an IdP writes reads back the same. Entra ID's forms are understood: `phoneNumbers[type eq "work"].value` and `addresses[type eq "work"].locality` create the typed value when it is missing, and `manager` may be a bare id. Users with enterprise attributes list the extension URN in `schemas`. `ims`, `photos`, `entitlements`, `roles` and `x509Certificates` are still accepted and dropped.
- **SCIM filters join comparisons with `and` and `or`** (`and` binds tighter, up to 20 comparisons), and Groups filter on `members`/`members.value` and `externalId`, which covers Entra ID's membership check `id eq "<group>" and members eq "<user>"`. Parentheses, `not` and value-path filters are still refused with `400 invalidFilter`.
- **SCIM `attributes` and `excludedAttributes` work everywhere**: on every list, search and single read of users and groups (user reads ignored `excludedAttributes`, and group reads ignored `attributes`), and on PUT and PATCH responses. Names are case-insensitive and may be dotted or URN-prefixed. A group read with `excludedAttributes=members` no longer loads its members.
- **SCIM Bulk resolves `bulkId` references** (RFC 7644 §3.7.2): `"bulkId:<id>"` in an operation's data or path becomes the id the referenced `POST` created, in whatever order the operations are listed. An unresolvable (unknown, failed or circular) reference fails that operation with `409 invalidValue`; before, the literal string was used.
- **Docs: configuring Entra ID and Okta.** The SCIM guide has step-by-step setup for Microsoft Entra ID and Okta (and OneLogin) with the exact base URL and bearer token, what each client sends, and sections on passwords, discovery, replace semantics and attribute selection.
- **Docs: Migrating from Authentik.** The Authentik importer (`POST /admin/migration/authentik`, the console's Migration Wizard and now the CLI) had no guide. The new page covers creating an API token, fetching every page of users, groups, OAuth2 providers and OAuth sources, reading password hashes from Authentik's database (the REST API does not return them) and putting it all in one file, then the dry run, the import, the report and every warning it can contain, which Django hashers carry over, the mapping from Authentik concepts, and the steps after the import: PKCE for public clients, web origins and grant types, e-mail verification, identity provider URLs and `trustEmail`, the issuer and `sub` change, MFA re-enrolment, testing, cut-over and rollback. Linked from the sidebar, the Keycloak and Auth0 guides, the CLI page, the docs home page and the README.
- **`idenplane migrate authentik`.** The CLI imports an Authentik file like the other importers: `idenplane migrate authentik --file <path> --realm <name> [--dry-run] [--add-memberships-to-existing-users] [--json]`. The four `migrate` subcommands now share one implementation.
- **Sign in through a SAML 2.0 identity provider.** A realm can add Microsoft Entra ID (Azure AD), Okta, ADFS, Google Workspace, Keycloak or any SAML 2.0 IdP as an identity provider (`providerType: "saml"`), with Idenplane as the SAML service provider. It shows on the login page and in a custom flow's `social` step like an OIDC provider, and the external account is linked to, or creates, a local one through the same first-login and account-linking path (`trustEmail`, link-only, profile sync); the realm's MFA policy then applies as usual. See the new guide _Sign in with a SAML identity provider_.
  - **Settings** (`samlConfig`): IdP entity ID, SSO URL with the HTTP-Redirect or HTTP-POST binding, up to five IdP signing certificates (any of them verifies, for rollover), NameID format, signed AuthnRequests (RSA-SHA256, with the realm's signing key), require signed assertions (default on) and/or responses, SHA-1 opt-in (default off), clock skew (default 60 s), an SLO URL (stored only), the subject attribute and the email, first name, last name and username attribute mapping (the usual Entra ID, ADFS, Okta and LDAP names are tried when none is set).
  - **SP metadata** per realm and provider at `/realms/{realm}/broker/{alias}/saml/metadata` (its URL is the SP entity ID); the ACS is `/realms/{realm}/broker/{alias}/saml/acs`. The signing certificate is a stable self-signed certificate for the realm's signing key.
  - **Response checks:** strict parsing (no DTD or entities, comments, processing instructions, CDATA or duplicate IDs; schema-shaped Response and Assertion); signatures checked against the configured certificates only, RSA-SHA256/512 only unless SHA-1 is allowed, never HMAC; every value read from the bytes the signature covers (XML signature wrapping); `InResponseTo` bound to this sign-in's AuthnRequest; `Destination`, `Recipient`, `Audience`, `Issuer`, `NotBefore`/`NotOnOrAfter` with skew, bearer confirmation and NameID format checked; each assertion ID and each sign-in accepted once across all processes; the sign-in bound to the browser that started it (an HttpOnly cookie), so a response cannot be finished in someone else's browser. The RelayState is a short random value; the state stays on the server.
  - **Admin API and console:** `providerType: "saml"` is accepted with `samlConfig` validated in full; `POST /admin/realms/{realm}/identity-providers/saml-metadata` reads IdP metadata (pasted, or from an https URL fetched with the SSRF-safe client) into settings; a SAML provider's representation carries `samlSp` (entity ID, ACS URL, metadata URL). The console's identity provider form has a SAML variant with a metadata import box and the SP values to copy; the "(not supported)" label for SAML is gone.
  - **Imports:** the Keycloak importer brings SAML identity providers over (`idpEntityId`, SSO URL and binding, certificates, NameID format, signing flags, SLO URL, clock skew, principal attribute, attribute mappers); Auth0 `samlp` connections and Zitadel SAML IdPs are imported when the export carries the IdP metadata; realm import v1/v2 keeps `samlConfig`. An incomplete SAML provider is still skipped, now with every missing setting in the report, and an imported one comes with a reminder to give the IdP Idenplane's SP metadata.
  - **Not supported:** encrypted assertions (refused, with a message to turn encryption off at the IdP), IdP-initiated sign-in, SAML single logout, the artifact binding, and non-RSA keys.
  - The ACS accepts a form body up to 600 KB (a SAMLResponse up to 512 KB, for IdPs that send many group claims); every other endpoint keeps the 100 KB limit.
  - Migration: adds `saml_broker_requests` (sign-ins in progress) and `saml_broker_assertion_ids` (the replay check), both cleaned up every five minutes; `identity_providers.saml_config`, unused until now, holds the settings.

### Changed

- **npm packages are published with trusted publishing.** The publish workflows for `idenplane-sdk`, `idenplane-angular`, `idenplane-nextjs`, `idenplane-vue`, `idenplane-mcp` and the new `idenplane-cli` workflow authenticate to npm with the job's GitHub OIDC token (npm trusted publishing) and attach provenance, so no long-lived npm token is needed once each package names its workflow as a trusted publisher. `NPM_TOKEN` remains a fallback. `idenplane-mcp` now publishes with provenance too.
- **`idenplane-cli` is published from CI.** A new `publish-cli.yml` publishes `packages/idenplane-cli` on `cli-v*` tags, after a typecheck, tests and a tag/version check. `idenplane-cli` 1.1.0 adds `idenplane plugins hash`.
- **SCIM discovery claims only what works.** `/ServiceProviderConfig` no longer lists an `apiKey` authentication scheme the server never accepted, its Bulk `maxPayloadSize` (10 MB) now matches the real limit (1 MiB), and it links to the SCIM guide. `/Schemas` describes `password` (`writeOnly`, `returned: never`), drops the attributes that are not stored, gives every attribute the characteristics RFC 7643 §7 lists, and fixes `returned` flags that contradicted the responses (`groups` and `emails.primary` were `never` but returned; `phoneNumbers` and `addresses` were `always` but never returned). Schemas, resource types and the configuration carry `meta`, and are found case-insensitively.
- **SCIM request bodies may be up to 1 MiB** (other endpoints keep 100 KB), so Okta can `PUT` a group with thousands of members; the limit is the Bulk `maxPayloadSize` advertised.
- **SCIM `PUT` replaces** (RFC 7644 §3.5.1): a stored attribute left out of the body is cleared, except `active` and `password`, which are kept. `PUT /Users/{id}` kept the old name and email when the body left them out, and `PUT /Groups/{id}` kept the old members when the body had no `members`. `id`, `meta` and `groups` in a PUT or POST body are ignored rather than refused.
- **SCIM `PATCH /Groups/{id}` is one transaction and answers 204** unless the request asks for `attributes`/`excludedAttributes`, then 200 with the group: returning the whole member list after each of Entra ID's member batches cost more than the change. Bulk reports group PATCHes as `204` and every DELETE with its `location`.
- **SCIM uniqueness is case-insensitive.** `userName`, email and group `displayName` are checked the way the `eq` lookup compares them, so a client can no longer create `Ada` next to `ada` and then get two results from its `userName eq` lookup, which Entra ID and Okta treat as an error.
- **SCIM list pages are ordered by name, then id**, so pages never overlap or skip a resource.
- **Logout tokens go only to the clients the session was used with.** The user's own sign-out sent a logout token, carrying the user's id, to every client of the realm with a `backchannelLogoutUri`, including apps the user had never signed in to. It now sends one only to the clients holding the session's refresh tokens (falling back to the client of the authorization code the session came from, and, when neither is recorded, as for refresh tokens issued before they recorded their client, to every client with a `backchannelLogoutUri` as before), and always names the session (`sid`): a client with `backchannelLogoutSessionRequired: false` used to get a `sub`-only token, which tells it to end all of the user's sessions, when only one had ended. It still gets a single `sub`-only token when the user is signed out everywhere.
- **A logout naming only the user no longer ends their offline sessions.** RP-initiated logout with an ID token that has `sub` but no `sid`, and an inbound logout token with `sub` only, ended every session of the user, offline ones included, which Back-Channel Logout 1.0 §2.7 says normally should not happen. They now end the user's sessions and leave offline sessions alone (they are also limited to the realm's own users). Signing out with the offline sign-in's own ID token or refresh token still ends that offline session.
- **Logout tokens are explicitly typed** with the `typ` header `logout+jwt`, as Back-Channel Logout 1.0 §2.4 recommends (it was `JWT`), and the token is sent form-encoded with `URLSearchParams`. RP libraries that follow the specification accept both; one that compares `typ` to `JWT` must accept `logout+jwt`.

### Fixed

- **Identity provider types stored in another case are normalized.** Since 0.12.0 the admin API stores `providerType` in lower case, but rows saved earlier could read `OIDC`, `OAuth2` or `SAML`, which the console showed as an unsupported type that had to be changed before saving. Migrations rewrite them to the canonical value.
- **A password reset by email now applies the password history.** `passwordHistoryCount` was enforced in the account console, on the expired-password page and for admins, but the reset-by-email page accepted any password, the current one included. It now refuses a recent password with "Password was used recently" before the reset link is used up, so the user can choose another password with the same link.
- **The Authentik importer takes what Authentik's API returns.** Before, the file had to be reshaped by hand, and the shapes Authentik actually returns failed:
  - a section given as a whole paginated response (`{pagination, results}`), or anything else that is not a list, made the endpoint answer `500`. Paginated responses are now unwrapped, and any other shape is refused with `400` naming the section;
  - a user's `groups` lists group pks (UUIDs); memberships now resolve by pk or by name;
  - Authentik's `email: ""` for users without an address was stored as an address, so the second such user failed on the one-address-per-realm rule. It is now stored as no address. A user whose address is already taken (in the realm, or earlier in the file) is imported without it, with a warning naming the other user, in dry runs too;
  - `redirect_uris` in Authentik's own shapes (a newline-separated string before 2024.10, a list of `{matching_mode, url}` since) broke the client. All three shapes are read; strict entries are kept, and regex entries, which Idenplane cannot match, are left out with a warning naming the client;
  - service accounts and outpost accounts (`service_account`, `internal_service_account`) were imported as people. They are now skipped, each with a warning;
  - a source's display name became the identity provider alias as is (spaces and capitals included, unlike the admin API's rule). The alias is now the source's slug, or its slugified name, checked against the same rule; a source with neither is skipped with a warning, and so is a source whose alias an earlier source in the file already uses (the warning names both). Its `profile_url`, `oidc_jwks_url` and the issuer from `oidc_well_known_url` are now carried over;
  - Django `bcrypt$$2b$...` hashes were dropped; they are now carried over and verified (and moved to Argon2id on first sign-in). `bcrypt_sha256` is still dropped, with a warning that says why, and Django's unusable-password marker gets its own warning instead of being printed as a hasher name;
  - a failed group membership counted a created user as failed too; it is now reported on its own (`group_membership`). Users that already exist keep their memberships unchanged by default, and the report says how many were left out; the new request option `addMembershipsToExistingUsers` (`--add-memberships-to-existing-users` in the CLI) adds the memberships they are missing, matched by username, never removing any, with a line per user. It is opt-in because a local account that only shares a username would get the Authentik user's groups and their roles;
  - a confidential provider without a secret became an enabled client that could not authenticate; it is now imported disabled, with a warning;
  - sub-groups were flattened; they are now imported under their parent. Group `is_superuser`, RBAC roles and attributes, user attributes, MFA devices and user-source links were dropped without a word; each is now reported. User attributes that match a custom attribute defined in the realm are imported.
- **Migration guides gave the wrong request size and password-grant behaviour.** The Keycloak and Auth0 guides said the import endpoints accept 100 KB; since 0.11.0 they accept 10 MB. They also said migrated users fail the password grant until a first browser sign-in; the password grant checks imported hashes like the login page and upgrades them the same way.
- **A federated sign-in for an account already linked to the provider through another external account no longer fails with a server error.** When an OpenID Connect (or SAML) provider vouched for a new subject whose trusted, verified email belonged to a local account already linked to that provider, the sign-in hit a database constraint and returned 500 (in a custom flow, the login transaction ended). It is now refused with a clear message (HTTP 409; in a flow the `social` step fails and its fallback can run) and recorded as a `LOGIN_ERROR` login event with error `federated_identity_conflict`, naming the provider and both subjects. The account is never relinked to the new external account.

## [0.12.0] - 2026-11-17

Session security and making advertised features real. A password or second-factor change now ends the user's other sessions, realms can set an SSO session idle timeout, and response time no longer reveals which usernames exist. Users imported with bcrypt or PBKDF2 hashes can now confirm their password everywhere, not only at sign-in.

### Before you upgrade

- **A database migration runs at startup.** It adds `realms.sso_session_idle_timeout` (default 0, off) and `login_sessions.last_activity_at`. It changes no existing data, and no one is signed out by the upgrade.
- **Helm:** the `networkPolicy` values changed shape (the old block selected labels that matched nothing, and rendered nothing). A values file that still carries the old `networkPolicy` block fails the chart's schema on `helm upgrade`; remove it, or rewrite it as in the chart README. The chart is now 0.8.0.
- **Behaviour you may notice:**
  - an admin setting a user's password or removing their MFA signs that user out everywhere, offline tokens included;
  - a password change in the account console signs the user's apps out;
  - the "send test email" endpoints return an error status when nothing was sent;
  - realm and migration imports skip identity providers the broker can't use (SAML, unknown types) and list them in the report.

### Security

- **Credential resets by an admin now end the user's sessions.** When an admin set a user's password (`PUT /admin/realms/{realm}/users/{id}/reset-password`) or removed their second factors (`DELETE .../users/{id}/mfa`, `.../mfa/totp`, `.../mfa/sms`), the user's sessions and refresh tokens stayed valid, so someone signed in with the old credentials stayed signed in, for up to 30 days with an offline token. Each of these now signs the user out everywhere: every OAuth session ends and its refresh tokens are revoked (offline tokens included), and every browser SSO and forward-auth proxy session ends. Access tokens already issued stay valid until they expire (5 minutes by default). SCIM cannot set a password, so it has no such path.
- **Changing your password in the account console now signs you out everywhere else.** Every other SSO session, every OAuth session (offline tokens included) and every proxy session ends; the browser that made the change stays signed in, and apps can sign the user in again silently through it. A password changed because it expired, during sign-in, ends every existing session the same way. The reset-by-email path already ended every session and is unchanged, apart from also ending proxy sessions.
- **An admin's console tokens now end when their credentials change.** Resetting an admin's MFA (`DELETE /admin/admin-accounts/{id}/mfa`), setting a `master` realm user's password, disabling them, or signing them out of all sessions makes every console token they hold stop working at once. Console tokens are stateless JWTs that could only be revoked one by one, so they used to stay valid for up to an hour. The check reuses the revocation lookup every console request already makes. Console tokens now carry their issue time in milliseconds (`iat_ms`), so an admin can sign in again right away. An admin who sets their own password through the users API is signed out of the console too, and signs in again with the new password.
- **Signing a user out of all sessions could miss a session created at that moment, and missed proxy sessions.** The admin "sign out all sessions", disabling a user and SCIM deactivation read the user's session list first and ended those, so a sign-in completing in between survived; they now end every session of the user in one statement each, in one transaction, and end forward-auth proxy sessions too.

### Added

- **SSO session idle timeout** (`ssoSessionIdleTimeout`, Keycloak's setting of the same name). A realm setting, in seconds: a browser SSO session not used for that long ends (an authorization request or a hosted page reading the cookie counts as use), and each normal refresh token is issued for at most that long, so an OAuth session that is not refreshed in time ends. Offline sessions are not affected. **Off (`0`) by default, for new and upgraded realms**, so the upgrade signs no one out; it matters once `refreshTokenLifespan` is raised above its 30-minute default. Set it in the admin API (`PUT /admin/realms/{realm}`; `0` or at least `60`) or the console (**Realm settings > Tokens**), longer than `accessTokenLifespan`. The last use of a browser session is written at most once a minute, so a session can end up to a minute early, never late. Idle SSO sessions are not listed or counted as active, and the hourly clean-up deletes them; an OAuth session whose refresh token expired from idleness can no longer be refreshed but stays listed until its maximum lifetime. An idle timeout applies to an OAuth session from its next refresh token: tokens issued before it was set keep their expiry. Keycloak imports carry the setting over, so an imported realm keeps Keycloak's idle timeout (30 minutes by default). Migration: adds `realms.sso_session_idle_timeout` (default 0) and `login_sessions.last_activity_at` (existing sessions count as used at the upgrade).
- **Helm: `networkPolicy` now renders a NetworkPolicy.** The chart had a `networkPolicy` value but no template, so setting it did nothing. With `networkPolicy.enabled: true` (off by default) the Idenplane pods accept traffic only on the application port, from the sources in `networkPolicy.ingress.from` (any source when empty), and reach out only to DNS, PostgreSQL (the bundled pod, or `networkPolicy.egress.postgresql.port`/`.to` for an external database), the bundled Redis when enabled, and the rules in `networkPolicy.egress.extraRules`. `networkPolicy.egress.enabled: false` restricts ingress only. The value's shape changed (`ingress.rules`/`egress.rules` are replaced by `from`, `dns`, `postgresql` and `extraRules`, and the schema rejects the old keys); the old keys never had an effect. See the chart README and the Kubernetes guide.
- **`idenplane plugins hash` exists.** The server's error for an unverified plugin in production said to generate a manifest with `idenplane plugins hash`, but the CLI had no such command. It now prints, or with `--write` writes, the integrity manifest the plugin loader checks: `plugins/.manifest.json`, or with `--npm` `node_modules/.idenplane-plugin-manifest.json`, mapping each plugin's directory or package name to the SHA-256 of the entry file the server loads. The loader now accepts a local plugin's directory name as its manifest key (before, only the entry file's absolute path matched, so a manifest made on one machine failed in a container), reads the local manifest from the plugins directory it scans, and compares hashes case-insensitively. Manifests keyed by file path keep working.

### Changed

- **OpenSSF Scorecard sees the Gradle wrapper validation.** The two `gradle-wrapper.jar` files were already checked against Gradle's checksums in CI, but Scorecard only counts that when the validating workflow has already succeeded on the commit it scans, and it scanned on push, before CI finished. A dedicated, seconds-long `Gradle wrapper validation` workflow now runs on every push to dev and weekly, and Scorecard starts when it completes.
- **PR hygiene runs the checks it lists, on the PRs contributors open.** `pr-hygiene.yml` said it blocks workflow changes from contributor PRs, but no step did, and it ran only on PRs to `main`, while contributor PRs target `dev`. It now runs on PRs to `dev` and `main`, diffs each against the PR's own base branch (it always diffed against `main`), and fails a PR from a fork that changes `.github/workflows/`. Branches of this repository (the maintainer's, Dependabot's, the dev→main promotion) may still change workflows.

### Removed

- **OIDC discovery no longer advertises `passkey_endpoint`.** A realm with WebAuthn enabled listed `passkey_endpoint: {realm}/webauthn`, a URL nothing served. The field is not defined by OpenID Connect Discovery or any other specification, and nothing read it. The WebAuthn endpoints that do exist are still advertised as `webauthn_registration_endpoint` and `webauthn_authentication_endpoint`.

### Fixed

- **Offline sessions counted toward the per-user session limit, and sign-ins evicted them.** `maxSessionsPerUser` counted a user's offline sessions (`offline_access`) with their normal ones, so with a cap of 10 the eleventh sign-in could end an app's 30-day offline grant, and an offline sign-in could end a normal session. Offline sessions are now outside the cap: they don't count, a new sign-in never evicts one, and creating one evicts nothing.
- **A test email that was not sent is now an error, not HTTP 200.** `POST /admin/realms/{realm}/email/test` answered 200 with `{"success": false}` for a missing recipient or a realm without email settings, and `POST /admin/realms/{realm}/smtp/test` answered 200 with the provider's raw error text when sending failed. Both now return `200` only when the provider accepted the message, `400` for a missing or invalid `to` or a realm without usable email settings, and `502` when the provider refused the message or could not be reached. The `502` message names the likely cause (rejected credentials, no connection, a refused address) and never carries the provider's error, the SMTP credentials or a stack trace; the full error is logged (`Test email for realm "<realm>" failed ...`). It is returned in production too, where other 5xx messages stay generic. The console shows that reason under **Send Test** and **Test Connection**. Scripts that checked `success` in a 200 response should check the status code; the Terraform provider's `SendTestEmail` now reports these failures.
- **Importers no longer create identity providers that cannot sign anyone in, and `providerType` is checked.** Idenplane's broker signs users in over OpenID Connect and OAuth 2.0 only; there is no SAML broker. The Keycloak, Auth0, Zitadel and Authentik importers still created SAML identity providers (enabled, with no endpoints), stored any unknown Keycloak type or Auth0 strategy (including passwordless `email`/`sms` connections) as `OIDC`, and created social providers with empty authorization and token URLs. Now an identity provider is imported only with a supported type (`oidc` or `oauth2`, stored lower-case), a client ID and `http(s)` authorization and token URLs, with its user-info and JWKS URLs, issuer and default scope when the export has them. Keycloak's `google`, `microsoft` and `github` providers and Auth0's `google-oauth2`, `windowslive` and `github` connections get those services' endpoints filled in. Anything else (SAML, unknown types, missing endpoints) is skipped, counted under `summary.identityProviders.skipped` and named in `warnings` with the reason, in dry runs too. A provider exported without a usable client secret (Keycloak's `**********`) is imported disabled, with a warning. Realm imports (version 1 and 2) skip an identity provider whose `providerType` is not `oidc` or `oauth2` and list it in `warnings`, and the admin API refuses any other `providerType` with `400` (the console no longer offers SAML). Identity providers already stored as `SAML` are not changed; the console shows them as "not supported" until another type is chosen.
- **Users still on a migrated password hash could sign in but not confirm their password anywhere else.** Sign-in accepts the bcrypt and PBKDF2 hashes the Keycloak, Auth0, Authentik and Zitadel importers write, but the account console (change password, add or remove an SMS phone, turn off the authenticator app, request or cancel account deletion) and the admin console sign-in checked the password with Argon2 only, so they rejected the right password. They now use the same check as sign-in, and a matched migrated hash is moved to Argon2id as on sign-in. The password-history check ("don't reuse your last N passwords") also understands bcrypt and PBKDF2 entries, so a reused password is still refused. A malformed or unrecognised hash never matches.
- **Response time no longer reveals which usernames exist.** A sign-in for a username that doesn't exist, a disabled account or an account without a password failed in a few milliseconds, while a wrong password for a real account took as long as an Argon2id check. The hosted login, the password grant and the admin console sign-in now spend one Argon2id check in those cases too.

## [0.11.1] - 2026-11-17

A security patch: a refresh token presented twice at the same moment could leave a valid refresh token behind after reuse was detected. No configuration or upgrade steps are needed when coming from 0.11.0. A client that presents a refresh token it has already redeemed now loses the whole session, not just its refresh tokens, and must sign the user in again.

### Security

- **A reused refresh token now ends its session.** When a refresh token is presented again after it was redeemed, every refresh token of the session was revoked, but a concurrent request that redeemed the same token could store its new refresh token right after that revocation, and that token kept working. The session is now ended as well, so the new token cannot be stored, or is removed with the session.

### Changed

- **Release workflow:** the publish job retries the SBOM attestation check for a few minutes, since Docker Hub can list a new attestation late (the v0.11.0 publish failed that check although the attestation was fine).
- **Tests:** the session-integration test no longer hands out the same host port twice in one run, which made it fail intermittently.

## [0.11.0] - 2026-11-16

A security release. Admin console sign-in gets a second factor (TOTP or passkeys), with an optional server-wide requirement. Five vulnerabilities are fixed, each with a GitHub Security Advisory: XML signature wrapping and replay of SAML AuthnRequests, authorization policies that failed open, and, in the client SDKs, an Angular interceptor that sent the access token to every origin and a `verifyToken` that accepted ID tokens and other clients' tokens. Offline tokens now last their configured lifetime, redirect URIs are matched exactly (RFC 9700), recovery codes are 120-bit, users migrated from Keycloak can sign in, and `matches` policy conditions are protected against ReDoS.

The SDKs are released separately: `idenplane-sdk` 2.0.0, `idenplane-angular` 2.0.0 and `idenplane-nextjs` 2.0.0 (breaking: see _Before you upgrade_), `idenplane-vue` 1.1.0.

**Before you upgrade:**

- **Redirect URIs are now matched exactly** (RFC 9700, OAuth 2.1). A `redirect_uri` or `post_logout_redirect_uri` must equal a registered value character for character: no trailing-slash, case, path or query-string differences, and never a fragment. The one exception is a loopback IP redirect URI of a native app (`http://127.0.0.1/...`, `http://[::1]/...`), which now matches on any port (RFC 8252). Exact entries already matched exactly, so clients registered with exact URIs are not affected.
- **Clients registered with `/*` wildcards keep working, and are now flagged.** The migration turns on a new per-client setting, `allowInsecureWildcardRedirectUris`, for every client that has a redirect URI or post-logout redirect URI ending in `/*`, so their sign-in does not break. That setting is insecure: any page below the wildcard can receive authorization codes. After upgrading, call `GET /admin/upgrade/health`: the `wildcard_redirect_uris` warning names each such client (`realm/clientId`). For each, register the exact callback URLs the application sends and turn the setting off (the console shows a warning with the switch on the client page; or `PUT /admin/realms/{realm}/clients/{clientId}` with the exact `redirectUris` and `"allowInsecureWildcardRedirectUris": false`). To find them before upgrading: `SELECT r.name, c.client_id FROM clients c JOIN realms r ON r.id = c.realm_id WHERE EXISTS (SELECT 1 FROM unnest(c.redirect_uris || c.post_logout_redirect_uris) u WHERE u LIKE '%/*');` — exact URIs can be added on 0.10 already, and work on both versions.
- **New wildcards are refused.** Creating or updating a client with a `/*` entry (admin API, console, setup wizard, realm import with the setting explicitly `false`) returns `400` unless `allowInsecureWildcardRedirectUris` is set on it, and turning the setting off while a wildcard is still registered is refused. A redirect URI containing `#` is refused. Keycloak imports, and realm exports from before 0.11.0, give a client with `/*` entries the setting and list it as an import warning.
- **Applications that relied on loose matching** (a trailing slash, an added query string, a different case) get `Invalid redirect_uri` at `/authorize`. Register the exact URI they send.
- Forward-auth return URLs (`allowedRedirectUris` of proxy applications) are not affected: they keep `/*` prefix matching.
- **Disabling a user now ends their sessions.** Re-enabling them no longer brings old refresh or offline tokens back; their apps must sign them in again.
- **Offline sessions get their full lifetime.** Offline sessions still alive at the upgrade are extended to `offlineTokenLifespan` from their sign-in (see _Fixed_); no action is needed. Sessions also now end exactly at their expiry instead of at the next hourly clean-up, so a normal session can end up to an hour sooner than before.
- **SAML service providers with a certificate registered must sign every AuthnRequest with RSA-SHA256 or RSA-SHA512.** Requests signed with SHA-1 (`rsa-sha1`, or a `sha1` digest) are refused, and there is no per-SP exception. Unsigned requests from such an SP were already refused. Over HTTP-Redirect the signature must now be in the query string (`SigAlg` and `Signature`), as the bindings specification requires: a request that carries an XML signature inside the redirected message is refused (see _Fixed_).
- **Every AuthnRequest must carry an `IssueInstant`** no more than 5 minutes old (with 3 minutes of clock skew either way) and an `ID` that is a valid `xs:ID` (it starts with a letter or `_`). Requests without them, or older, are refused, whatever the SP's signing settings. `SAML_REQUEST_MAX_AGE_SECONDS` and `SAML_CLOCK_SKEW_SECONDS` change the window. Keep the clocks in sync with NTP.
- **An AuthnRequest is accepted once.** A browser that resends an old request (back button, a bookmarked SSO URL) now gets `400 AuthnRequest has already been used`; the SP has to start a new sign-in. An SP that sends the same `ID` every time must be fixed.
- **A `Destination` on the AuthnRequest must be this realm's SSO endpoint** (`{BASE_URL}/realms/{realm}/protocol/saml`). A request without one is still accepted.
- **AuthnRequests with a DTD, comments, processing instructions, CDATA, duplicate `ID` attributes, or children the schema does not allow or that are out of schema order, are refused.** In particular an enveloped `<ds:Signature>` must come right after `<saml:Issuer>`, as the schema requires, not as the last child. Mainstream SP libraries already do this; check hand-built integrations.
- **An HTTP-Redirect AuthnRequest must not carry an XML signature inside the message**, for every SP, with or without a certificate. The bindings specification requires it to be removed; sign the query string instead.
- The migration adds the table `saml_request_ids`. Nothing else to do.
- **Authorization policies that cannot be evaluated now fail closed** (see _Security_). A stored policy with an unknown operator (a typo such as `equal` or `contain`), a value its operator cannot use (an invalid CIDR or regular expression, `in` or `notIn` without an array, a non-numeric bound, an array for `equals`), or an unknown `effect` or `logic`: as a **DENY** it now denies every request it applies to, as an **ALLOW** it never allows, and an unknown `effect` counts as DENY. Before, such a condition was simply false. After upgrading, `GET /admin/upgrade/health` lists each one in the `invalid_authorization_policies` warning (`realm/policy (EFFECT): path: problem`), and each evaluation logs a warning naming it; fix or delete them. To find candidates before upgrading: `SELECT r.name, p.name, p.effect, c FROM policies p JOIN realms r ON r.id = p.realm_id, jsonb_array_elements(coalesce(p.subject_conditions,'[]') || coalesce(p.resource_conditions,'[]') || coalesce(p.action_conditions,'[]') || coalesce(p.environment_conditions,'[]')) c WHERE NOT (coalesce(c->>'operator', '') = ANY (ARRAY['equals','notEquals','contains','in','notIn','greaterThan','lessThan','matches','ipInRange']));` (this finds unknown operators; the health check also checks the values).
- **Creating or updating a policy with such a condition is refused with `400`**, which names the condition (`subjectConditions[1]: unknown operator "contain" ...`). A realm import with one is refused too, with its path.
- **Client-scoped policies apply only to evaluations for their client.** An evaluation without `clientId` now gets the global policies only; before, it got every policy of the realm, client-scoped ones included. If your application calls `POST /admin/realms/{realm}/policies/evaluate` without `clientId` and relies on a client-scoped policy, ALLOW or DENY, pass the `clientId`, or make the policy global.
- **`ipInRange` matches IPv6 and IPv4-mapped addresses.** An IPv4 range now also matches `::ffff:a.b.c.d`, the form a dual-stack server reports for an IPv4 client, and IPv6 ranges work. A DENY on an IPv4 range can therefore start matching requests it missed before. An `environment.ip` that is present but is not an IP address makes an `ipInRange` condition fail closed.
- **Users imported from Keycloak before 0.11.0 may have no password.** The old importer did not read the credential format of Keycloak 7 and later (`secretData` / `credentialData`) and stored those users without a password hash, and importing again skips usernames that already exist. After upgrading, delete those users and import the export again, or have them reset their password. To list candidates (this also lists users who only ever sign in through a social or enterprise identity provider): `SELECT r.name, u.username FROM users u JOIN realms r ON r.id = u.realm_id WHERE u.password_hash IS NULL AND u.federation_link IS NULL ORDER BY 1, 2;`. Users imported from the legacy format need nothing: their old hashes now verify, SHA-512 ones included.
- **Migrated users' password hashes are upgraded on sign-in.** A user imported from Keycloak, Auth0 or Authentik whose hash is bcrypt, PBKDF2 or Argon2 with weaker parameters gets an Argon2id hash on the first successful sign-in. A database restored from before the upgrade still verifies both.
- **Admins who already have an authenticator app on their master realm account will be asked for it at console sign-in.** The console's second factor is the master account's own TOTP, passkeys and recovery codes. SMS codes are not accepted for the console; an admin whose only second factor is SMS signs in with the password as before, and should set up an authenticator app or a passkey.
- **Scripts that sign in with an admin's username and password** (`POST /admin/auth/login`) get `{"mfa_required": true, "mfa_token": …, "methods": […]}` and **no `access_token`** once that admin has a second factor. Finish with `POST /admin/auth/login/mfa` (`{"mfa_token", "method": "totp" | "recovery", "code"}`), or use the admin API key for automation. `idenplane login` and `idenplane init` in the CLI ask for the code.
- **Nothing is required on upgrade.** The migration adds the table `admin_security_policy` and writes no row. The new "Require a second factor for every admin" setting is **off** for an existing install and **on** for a new one (not under `DEMO_MODE`). To turn it on: have each admin set up a factor under **Two-factor** in the console header, then turn it on under **Admin accounts**, or set `ADMIN_MFA_REQUIRED=true`. An admin without a factor is never locked out: they can sign in, but only to set one up. `GET /admin/upgrade/health` warns while it is off and names the admins without a factor.
- **New installs created by automation:** a fresh database now requires a second factor for every admin, so a password-only admin token reaches only enrolment (`403` with `code: "admin_mfa_enrolment_required"`). Use the admin API key, enrol a factor, or set `ADMIN_MFA_REQUIRED=false` for a throwaway test instance.
- **The console's passkeys** use the host of `BASE_URL` as their relying party (or the master realm's WebAuthn RP ID). If the console is reached on another host name, set `ADMIN_WEBAUTHN_RP_ID` and `ADMIN_WEBAUTHN_ORIGINS`.
- **Recovery codes issued before 0.11.0 keep working.** After the first start, their stored hashes are replaced in the background (Argon2id); with many users this costs some CPU for a while. New codes have a new format (`xxxxxx-xxxxxx-xxxxxx-xxxxxx`).
- **SDKs (released separately from the server; they work with this and earlier servers):**
  - **`idenplane-sdk` 2.0.0:** `verifyToken` and everything built on it (`createIdenplaneMiddleware`, `createIdenplaneGuard`, `getServerSideAuth`, `createNextMiddleware`) require `audience`: the client ID, or IDs, whose access tokens your API accepts (an access token's `aud` is the `client_id` that requested it). Without it they throw a configuration error. ID tokens, logout tokens, admin tokens and tokens without `exp` are refused; every access token Idenplane issues carries `typ: "Bearer"`, older servers' included. Admin impersonation tokens carry the realm name as `aud` (not a client ID); add the realm name to `audience` if this API should accept them.
  - **`idenplane-angular` 2.0.0:** the HTTP interceptor sends the access token only to the Idenplane server and to the origins in the new `bearerTokenOrigins` option. An app that calls its own API on another origin must list it (`bearerTokenOrigins: ['https://api.example.com']`; for same-origin `/api/...` calls, the app's own origin), or those requests go out without a token.
  - **`idenplane-nextjs` 2.0.0:** needs `idenplane-sdk` 2.x. `withAuth`, `withAuthHandler`, `getServerAuth` and `getServerUser` require `audience`; `getServerAuth`/`getServerUser` now verify the cookie's token and need a configuration and `jose`. To fill the `idenplane_access_token` cookie, mount the new `idenplane-nextjs/session` route handler and call `syncSessionCookie(client)`.
  - **`idenplane-vue` 1.1.0:** no action needed. To use one client in a module-level router guard, pass it to both: `app.use(IdenplanePlugin, { client })` and `createAuthGuard(options, client)`.

### Security

- **`matches` policy conditions can no longer stall the server (ReDoS).** The pattern, written by an administrator, ran against request values with JavaScript's backtracking engine. Patterns are now limited to 256 characters with no backreferences and no repeated group that itself repeats or alternates (such as `(a+)+`), and values over 2,048 characters are not tested (the condition fails closed). Stored patterns outside these rules fail closed and are listed by `/admin/upgrade/health`.
- **Authorization policies failed open.** An operator in a policy condition was never validated, and a condition the engine could not evaluate (an unknown operator, an invalid CIDR or regex, `in` without an array) was evaluated as "does not match". A DENY policy with a typo in an operator therefore never denied, silently, and an IPv4 `ipInRange` DENY never matched a client reported as `::ffff:a.b.c.d`. Now conditions are validated when a policy is saved (`400`) and on realm import, and at evaluation a policy that cannot be evaluated fails closed: a DENY matches, an ALLOW does not, an unknown effect is a DENY, and the server logs a warning. `ipInRange` uses `net.BlockList`: IPv4, IPv6, CIDR blocks and single addresses, with IPv4-mapped IPv6 addresses matching their IPv4 network. Client-scoped policies no longer apply to evaluations that do not name their client. The upgrade health check lists policies that cannot be evaluated. See _Before you upgrade_.
- **Angular SDK: the HTTP interceptor sent the user's access token to every origin** (`idenplane-angular` 1.0.1 to 1.0.2). `AuthInterceptor` and `authInterceptor` added `Authorization: Bearer <access token>` to every request the app made, so third-party APIs, CDNs and analytics endpoints received a token that could be replayed against the user's APIs until it expired; a `401` from any of them also triggered a token refresh. From `idenplane-angular` 2.0.0 the token goes only to the Idenplane server and to the origins listed in `bearerTokenOrigins`, matched exactly by scheme, host and port (look-alike hosts, another port or scheme, and URL tricks such as `https://api.example.com@evil.com` never match), and only those origins' `401` responses trigger a refresh.
- **JavaScript SDK: `verifyToken` accepted ID tokens and tokens issued to other clients** (`idenplane-sdk` 1.0.1 to 1.2.0, `idenplane-nextjs` `withAuth`/`withAuthHandler` 1.0.1 to 1.0.2). It checked the signature and the issuer only. The realm signs ID tokens, logout tokens and admin tokens with the same key as access tokens, and issues access tokens to every client of the realm, so an API protected with `verifyToken` (or the Express middleware, NestJS guard and Next.js helpers built on it) accepted an ID token — which travels in logout URLs as `id_token_hint` — or an access token minted for a different application, as a valid access token (RFC 8725 §3.11, ASVS 5.0 V9.2.2). From `idenplane-sdk` 2.0.0 it requires `typ: "Bearer"` and a configured `audience`, requires `exp`, `sub`, `iss` and `aud`, and accepts asymmetric algorithms only.
- **Redirect URIs are matched exactly** (ASVS 5.0 V10.4.1, RFC 9700 §2.1 and §4.1.3). A registered redirect URI ending in `/*` matched any path below it, so any page there, an open redirect or user-controlled content included, could receive authorization codes. Now a `redirect_uri` (at `/authorize`, at the broker and for magic-link callbacks) and a `post_logout_redirect_uri` must equal a registered value, without normalisation, and a fragment is always refused. Loopback IP redirect URIs match on any port (RFC 8252 §7.3); `localhost` does not get this. The old wildcard behaviour is kept only for clients with the new, per-client `allowInsecureWildcardRedirectUris`, documented as insecure, and even then a match must stay on the registered origin and below the registered path (no `..`, `.` or encoded `/`, `.`, `\`). **Why a flag rather than removing wildcards outright:** removing them would break sign-in for every application registered that way at the moment of the upgrade, with no way to upgrade first and fix the clients after; rejecting them silently would be worse. The flag keeps the insecure behaviour only where it already was, under a name that says what it is, and the upgrade health check and the console make each such client visible until it is fixed. See _Security → Secure defaults_.
- **Disabling a user in the admin API or console now signs them out everywhere**, as SCIM deactivation already did: every session ends and the refresh tokens, offline tokens included, are revoked. Before, the tokens were only refused while the user was disabled, and worked again once the user was re-enabled.
- **AuthnRequest signatures are no longer open to XML signature wrapping.** The IdP verified the first signature it found in the document, then read the AuthnRequest's fields from the document root, without checking that the signature covered that root. A signed request from a registered SP could be rewrapped so that the IdP verified the original and acted on altered fields (ACS URL, request ID, NameID policy). Over HTTP-POST, the request must now have exactly one signature, a direct child of the AuthnRequest, with exactly one reference, to the AuthnRequest's `ID`; after verification, every field is read from the bytes the signature covers. Over HTTP-Redirect, the signature is verified over the query string exactly as received (`SAMLRequest`, `RelayState`, `SigAlg`), and `RelayState` is taken from those bytes. Only RSA-SHA256/512 with SHA-256/512 digests is accepted, and the certificate in a request's `KeyInfo` is never used.
- **AuthnRequests can no longer be replayed.** Request IDs were not tracked and `IssueInstant` was not checked, so a captured request could be sent again at any time. Each accepted request `ID` is now recorded per service provider in PostgreSQL, under a unique index shared by every replica and `WEB_CONCURRENCY` worker, until the request is too old to pass the `IssueInstant` check; a second use is refused. `IssueInstant` must be recent, and `Destination`, when present, must be this endpoint. Expired records are deleted every 5 minutes by the elected leader.
- **Admin console sign-in asks for a second factor** (OWASP ASVS V6.3.3, the top gap in the 0.10.0 assessment). Admins can set up an authenticator app (TOTP, with replay protection) and passkeys for their console account; once they have one, sign-in asks for it after the password. Wrong codes count towards the master realm's lockout, each sign-in allows five answers, and the second step is a one-time handle of its own (the hosted login pages cannot use it). Admin tokens now record `amr`, `acr` and `auth_time`.
- **MFA can be required for every admin**, server-wide (`admin_security_policy`, or `ADMIN_MFA_REQUIRED`). It is on for new installs. An admin without a factor while it is required reaches only enrolment; a password-only session of an admin who has a factor (for example one from before the upgrade) reaches only step-up. Both are decided on every request, from the database.
- **Sensitive admin actions need a recent second factor (step-up):** removing a factor, new recovery codes, resetting another admin's MFA, turning the requirement off, and — now usable from the console — resetting an end user's MFA and unlocking a user. These used to look for a step-up on a hosted-login session the console could never send. `POST /admin/auth/step-up` issues a fresh token.
- **Recovery codes are 120-bit** (ASVS V6.5.2), for admins and end users, stored as SHA-256. They were 32-bit and stored as an unsalted SHA-256, which a copy of the database gave away in seconds. Codes issued before 0.11.0 keep working; their hashes are rewrapped in Argon2id at start-up.
- **Admin MFA changes are always audited:** every enrolment, removal, new set of recovery codes, reset and change of the requirement is an admin event in the master realm (`resourceType: ADMIN_MFA`), recorded even when admin events are off there, and logged.

### Added

- **`SAML_REQUEST_MAX_AGE_SECONDS`** (default 300) and **`SAML_CLOCK_SKEW_SECONDS`** (default 180) set the AuthnRequest validity window.
- **Admin console:** a **Two-factor** page (`/console/mfa`) to set up an authenticator app (QR code and manual key) and passkeys, see and regenerate recovery codes (shown once, with copy and download), and remove factors; a second step on the sign-in page (code, recovery code or passkey); a step-up prompt for sensitive actions; and, on **Admin accounts**, each admin's factors, a **Reset MFA** action and the **Require a second factor for every admin** switch.
- **Admin API:** `POST /admin/auth/login/mfa`, `/login/passkey/options`, `/login/passkey`; `POST /admin/auth/step-up` (and `/step-up/passkey/options`, `/step-up/passkey`); `GET /admin/auth/mfa`, `POST|DELETE /admin/auth/mfa/totp`, `POST /admin/auth/mfa/totp/activate`, `POST /admin/auth/mfa/passkeys/options`, `POST /admin/auth/mfa/passkeys`, `DELETE /admin/auth/mfa/passkeys/{id}`, `POST /admin/auth/mfa/recovery-codes`; `GET|PUT /admin/admin-mfa/policy`; `DELETE /admin/admin-accounts/{userId}/mfa`. `GET /admin/auth/me` gains `mfa`, and `GET /admin/admin-accounts` each admin's `mfa`.
- **Break-glass:** the admin API key can reset an admin's MFA (`DELETE /admin/admin-accounts/{userId}/mfa`), always recorded. It still cannot reset an end user's MFA. See _Security → Admin console MFA_.
- **Environment variables:** `ADMIN_MFA_REQUIRED`, `ADMIN_WEBAUTHN_RP_ID`, `ADMIN_WEBAUTHN_ORIGINS`.
- **`GET /admin/upgrade/health`:** `admin_mfa` and `recovery_codes` warnings.
- **Docs:** _Security → Admin console MFA_; the ASVS assessment (V6.3.3, V6.3.4 and V6.5.2 now pass) and the threat model are updated.

### Fixed

- **Users migrated from Keycloak could not sign in.** The hosted login page checked every stored hash with Argon2 before trying the migrated format; Argon2 throws on a Keycloak PBKDF2 hash (`27500$...`), so the fallback never ran and the page showed the library's error text (`pchstr must contain a $ as first char`). The password grant and the device login page checked Argon2 only. Now one password check serves the login page, custom flows, the password grant, the device login page and the expired-password page. It reads the stored format: Argon2, bcrypt (`$2a$`, `$2b$`, `$2y$`), and PBKDF2 with SHA-1, SHA-256 or SHA-512 and the iteration count stored with the hash, comparing in constant time. A malformed hash is a wrong password (counted by brute-force protection), never an error. On a successful sign-in a migrated hash is replaced with Argon2id. The login page now shows only messages meant for the user; an internal error is logged and the page says "Sign-in failed. Please try again."
- **The Keycloak importer recorded the wrong password algorithm.** It ignored `credential.algorithm`, did not read the current Keycloak credential format (`secretData` and `credentialData`, Keycloak 7 and later), and labelled every credential `pbkdf2-sha256`, so SHA-512 and SHA-1 credentials could never verify. It now reads both formats and records `pbkdf2-sha1`, `pbkdf2-sha256`, `pbkdf2-sha512`, `argon2` (Keycloak 24+, rebuilt as a PHC string) and `bcrypt` (keycloak-bcrypt). Users imported before 0.11.0 from an export in the legacy credential format keep their password: a PBKDF2 row labelled `pbkdf2-sha256` is checked against SHA-256, SHA-512 and SHA-1. Users imported before 0.11.0 from a Keycloak 7+ export (`secretData`/`credentialData`) were stored without a password and still have none; see _Before you upgrade_. The Auth0 importer now also takes `custom_password_hash` with `argon2` and `pbkdf2` (PHC strings), and the Authentik importer Django's `pbkdf2_sha1`. A hash no importer can carry over is never stored under a wrong label: the user is imported without a password and the migration report has a warning naming them.
- **Imports over 100 KB were refused with `413`.** The JSON body parser kept body-parser's 100 KB default everywhere, while the migration API documented 10 MB. The import endpoints (`POST /admin/realms/import` and `POST /admin/migration/{keycloak,auth0,zitadel,authentik}`) now accept 10 MB; every other endpoint keeps 100 KB.
- **Next.js SDK: nothing set the access-token cookie its server helpers read.** `createAuthMiddleware`, `getServerAuth` and `getServerUser` read `idenplane_access_token`, which no part of the SDK, docs or quickstart ever set, so the documented middleware and Server Component setup never saw a signed-in user. `idenplane-nextjs` 2.0.0 adds `createSessionCookieHandlers` (`idenplane-nextjs/session`), which verifies the token and sets it as an `HttpOnly; Secure; SameSite=Lax` cookie that expires with it, refusing cross-site requests, and `syncSessionCookie(client)`, which keeps the cookie current across sign-in, refresh and sign-out. `getServerAuth` and `getServerUser` verify the token instead of only decoding it.
- **Vue SDK: the router guard could not share the plugin's client, and `AuthProvider` never initialised its client** (`idenplane-vue` 1.1.0). The plugin accepts an existing client (`{ client }`), so a guard defined in `router/index.ts` uses the same one; without an explicit client the guard looks it up when it runs (Vue 3.3+, vue-router 4.2+). A guard without a client redirected every route, the login route included, to the login route, which looped forever; now only protected routes fail closed. `AuthProvider` calls `init()` and accepts a `client` prop.
- **Go SDK: `IsRetryable` returned `true` for `context.Canceled`** and for requests ended by the caller's context deadline. It now returns `false` for those; an `http.Client` timeout with a live context is still retryable.
- **SDK API docs named packages that do not exist** (`@idenplane/angular`, `@idenplane/vue`, `@idenplane/nextjs`, `@idenplane/js`). They now use the published names: `idenplane-angular`, `idenplane-vue`, `idenplane-nextjs`, `idenplane-sdk`.
- **Offline tokens stopped working after about an hour instead of after the offline lifespan.** A session created with `offline_access` was given the normal session expiry (`refreshTokenLifespan`, 30 minutes by default), and the hourly clean-up deleted it, and its offline tokens with it, 30 to 90 minutes after sign-in. An offline session now lives for the realm's `offlineTokenLifespan` (30 days by default), counted from sign-in; normal sessions are unchanged. A rotated refresh token never outlives its session, and the refresh grant and token introspection check the session's expiry themselves instead of relying on the clean-up. Offline tokens are still ended by sign-out, a password reset, disabling or deleting the user, SCIM deactivation and the admin "sign out all sessions", and refresh token rotation and reuse detection apply to them as before. **Existing data:** offline sessions still alive at the upgrade (those with an offline refresh token that is neither revoked nor expired) are extended to `offlineTokenLifespan` from their sign-in, the lifetime they were issued for; offline sessions the clean-up already deleted cannot be restored, so those users sign in again once. Revoked and expired sessions are not touched.
- **The realms API docs listed `offlineSessionIdleTimeout`**, a setting that does not exist. The setting is `offlineTokenLifespan`.
- **HTTP-Redirect AuthnRequests compressed with raw DEFLATE are decoded.** The bindings specification requires raw DEFLATE (RFC 1951), which is what SP libraries send, but the IdP only inflated zlib-wrapped data and then failed to parse the request. Zlib-wrapped and uncompressed requests are still accepted.
- **Signed HTTP-Redirect AuthnRequests work.** The query-string signature (`SigAlg` and `Signature`) was ignored, so a standard signed Redirect request from an SP with a certificate was refused as unsigned; only a non-standard XML signature inside the redirected message was checked.

### Changed

- **`express` is now a declared dependency** (5.3.0, the version `@nestjs/platform-express` pins). The body-parser setup imports it, but it was only installed through NestJS.
- **`:latest` now moves only with a release.** It used to be rebuilt from every push to `main`, so it had a different digest from the release tag and was signed with the `main` identity. It is now the same image as the newest `vX.Y.Z` tag, verifiable with the release identity. Pushes to `main` still publish `:main-<sha>`.
- **Docs: corrected statements that did not match the code** (SAML IdP-only, OIDC-only brokering, `/admin/metrics`, NestJS 12 on Node 24, importer password hashes and SAML connections, SDK install notes, API reference and configuration options).

## [0.10.1] - 2026-11-16

A maintenance release. It removes two dependency trees that Idenplane never used: the GraphQL admin module, which was never mounted, and `@node-saml/node-saml`. With them goes a high-severity advisory in `@graphql-tools/utils` (GHSA-c4qx-w738-7hr3) that was not reachable. Other dependencies are updated.

No configuration or upgrade steps are needed when coming from 0.10.0. There is no GraphQL endpoint to migrate from: none was ever served.

### Removed

- **The unused GraphQL admin module (`src/graphql`) and its packages** `@apollo/server`, `@nestjs/apollo`, `@nestjs/graphql` and `graphql`. The module was never imported by the application, so no GraphQL endpoint was ever served, although the README listed a "GraphQL API". Removing it also removes a high-severity advisory in `@graphql-tools/utils` (GHSA-c4qx-w738-7hr3) that `@apollo/server` pinned to a vulnerable range; it was not reachable. Nothing changes for running servers.
- **`@node-saml/node-saml` dependency.** Nothing in Idenplane imported it. The SAML 2.0 IdP builds and verifies its XML with `xml-crypto`, `@xmldom/xmldom` and `fast-xml-parser`, and there is no SAML service-provider or SAML-brokering code that would use it. Removing it also drops `xml-encryption`, `xml2js`, `xmlbuilder`, `sax` and two old `xpath` copies from the install. This replaces the 5.1.0 → 5.2.0 Dependabot bump (#1859); 5.2.0's new SP-side checks have nothing in Idenplane to apply to.

### Changed

- **`ws` is now a declared dependency.** The session-events WebSocket (`/ws/events`) imports it, but it was only installed because the GraphQL packages depended on it.
- **Dependencies updated** (none closes a known vulnerability): NestJS packages `@nestjs/schedule` 12.0.4, `@nestjs/swagger` 12.1.2, `@nestjs/cli` 12.0.13; `fast-xml-parser` 5.12.1; admin console `jsdom` 31.0.1; Next.js example `idenplane-sdk` 1.2.0 and `jose` 6.2.17.
- **`@xmldom/xmldom` is now a declared dependency** (`^0.8.15`, the same copy `xml-crypto` uses). The SAML IdP imports it directly, but until now it was only installed because other packages depended on it.
- **Release workflow:** the publish job's verification step no longer fails after a successful signature check (a `head` pipe under `pipefail`), and Dependabot no longer proposes Node major versions for the Docker images; a Node major is bumped deliberately with CI.

## [0.10.0] - 2026-11-16

A security hardening release. New realms are now secure by default: brute-force protection and audit events are on. The release also publishes a threat model and an OWASP ASVS 5.0 Level 2 self-assessment, and closes the gaps the assessment found that could be fixed safely: token-type confusion at userinfo, a password-oracle path for locked LDAP users, sessions that survived a password reset, and more. Read _Before you upgrade_: existing realms are not changed.

**Before you upgrade:**

- **Existing realms keep their settings.** Brute-force protection and event recording are on only for realms created after the upgrade (through the admin API or console, an import file that doesn't set them, the setup wizard, or the `master` realm of a fresh install). The migration changes only the column defaults; it updates no row. To find realms that still have brute-force protection off, call `GET /admin/upgrade/health`: the `brute_force_protection` check is a warning that names them. The console's realm **Security** settings also show a warning while it is off.
- **To turn it on for an existing realm:** tick **Enable brute force protection** in the realm's Security settings, or `PATCH /admin/realms/{realm}` with `{"bruteForceEnabled": true, "maxLoginFailures": 10, "failureResetTime": 900, "lockoutDuration": 300, "permanentLockoutAfter": 0}`. For audit events, `{"eventsEnabled": true, "adminEventsEnabled": true}`. See _Security → Secure defaults_.
- **The `master` realm of a new install locks an admin account for 5 minutes after 10 failed sign-ins in 15 minutes.** Existing installs keep their master realm setting. If you turn it on for master, keep `permanentLockoutAfter` at `0`, so nobody can lock the admins out for good, and keep a second super-admin or the `ADMIN_API_KEY` for an emergency: `PUT /admin/realms/master/users/{userId}/reset-password` with the API key sets a new password and clears the lock (the unlock route needs an MFA step-up, so it refuses the key).
- **Scripts that send an ID token to `/userinfo`, to token introspection or to the session-events WebSocket** now get `401` (introspection: `{"active": false}`). Send the access token.
- **A password reset now signs the user out everywhere** and revokes their refresh tokens. Apps holding a refresh token for that user must sign the user in again.
- **Custom login or account templates with their own `<style>` block** must add `nonce="{{scriptNonce}}"` to it, or the browser ignores the styles. The built-in themes already do. See _Custom themes_.
- **If you provision users with SCIM:** users created by SCIM before 0.10.0 may have their `externalId` stored in `federationLink`, which makes them look LDAP-federated at sign-in. Clear `federationLink` on users that do not come from an LDAP federation. SCIM deactivation (`active: false`), as sent by Entra ID and Okta, now really disables the user and ends their sessions.
- **Admin API clients that send malformed input** now get `400`, `404` or `409` where some endpoints answered `500`.

### Security

- **Brute-force protection is on by default for new realms.** It was off unless an admin turned it on, so a new realm put no limit on online password guessing. The defaults are tuned against a lockout denial of service: 10 failures within 15 minutes lock the account for 5 minutes; the failures stay counted for the window, so a wrong password right after the lock locks it again (progressive lockout); there is no permanent lockout, which would let anyone disable an account by guessing. The trade-off is documented in _Security → Secure defaults_ and in `src/realms/realm-security-defaults.ts`, the one place the creation paths take the defaults from.
- **A locked LDAP user can no longer be used to test passwords.** In the password grant, a federation-linked user's password was checked against LDAP before the lockout, so a locked account answered "invalid credentials" for a wrong password and "locked" for the right one. Every path now refuses a locked account before any credential check, with the same answer whatever the password. Failed LDAP binds in the password grant now count towards the lockout.
- **userinfo, token introspection and the session-events WebSocket accept only access tokens** (ASVS 5.0 V9.2.2). They accepted any JWT the realm signs, so an ID token, a back-channel logout token or, in the master realm, an admin token was treated as an access token.
- **A password reset ends every session of the user** and revokes their refresh tokens (ASVS 5.0 V7.4.3), so whoever knew the old password is signed out.
- **Disabled users no longer get tokens from an approved device code or an authorization code** issued before they were disabled. Device approval also refuses disabled users, with the same answer as for unknown ones.
- **Lockout emails escape the username and realm name.** Usernames from SCIM, LDAP or an external IdP have no character rules, and the lockout email put them into HTML as is.
- **A compressed SAMLRequest is no longer inflated without a limit.** Inflation now stops at the 256 KB request limit instead of expanding the whole request before the size check.
- **Back-channel logout and audit-stream deliveries no longer follow redirects**, so a logout token or audit record goes only to the configured URL.
- **`/health/ready` no longer returns the database driver's error text.** The endpoint is public, and the message could name database hosts and users. It is logged instead.
- **Every temporary lockout is logged** at `warn` level, not only permanent ones.
- **Simultaneous failed sign-ins are all counted.** Failures were counted in a serializable transaction, which PostgreSQL aborts under a burst of concurrent guesses; after the retries ran out a failure could go uncounted. The transaction now locks the user's row first, so concurrent failures for one user queue instead of aborting.
- **A user deactivated or deleted through SCIM is signed out everywhere.** Their sessions end and their refresh tokens are revoked, and their access tokens stop passing introspection and userinfo. Before, Entra ID's deactivation was ignored entirely (see _Fixed_), and even a working deactivation left sessions open. Re-activating the user does not bring the old tokens back.
- **SCIM filters can no longer read arbitrary user columns.** Any attribute name went straight into the database query, so a SCIM token could filter on `passwordHash` (testing hash prefixes) or override `realmId` to list another realm's users. Only the documented attributes are filterable now; anything else is a 400 `invalidFilter`.
- **SCIM no longer writes `externalId` into `federationLink`**, the LDAP federation link, which made SCIM users look LDAP-federated at sign-in. Users provisioned before this release keep the old value; clear `federationLink` on users that are not from an LDAP federation.
- **Passwords sent over SCIM are left out of the admin audit event.**
- **Malformed requests no longer crash endpoints.** An OWASP ZAP scan of the API made about 30 endpoints answer 500. The causes:
  - a request with no body: Express 5 leaves the body undefined, so revoke, back-channel logout, device, step-up, the risk policies, SCIM mappings and protocol mappers crashed;
  - a NUL character in any field, which PostgreSQL rejects;
  - an unparseable date or number in a query string (the event, admin-event and NHI audit-log lists and exports, pending registrations).

  A missing body is now `{}`, so the usual validation answers 400, and a NUL character is refused with 400 before it reaches the database. Database errors caused by the input (a wrong type, a value too long, a duplicate) now answer 400, 404 or 409 with a generic message. Before, they answered 500.

- **Hosted pages: stricter CSP for styles.** A `<style>` element must now carry the page's nonce, so injected markup cannot add a stylesheet (CSS can read form values through attribute selectors). `style` attributes are still allowed. **Custom templates with their own `<style>` block must add `nonce="{{scriptNonce}}"` to it.** The built-in themes already do. Pages that load a CAPTCHA keep the previous rule.
- **New response headers.**
  - `Permissions-Policy` turns off camera, microphone, geolocation, payment, USB and similar features. Passkeys, the clipboard and fullscreen stay available to Idenplane's own pages.
  - `Cross-Origin-Resource-Policy: same-origin` everywhere, except `cross-origin` for `/themes/`, so client apps and webmail can still show realm logos.
  - `Cache-Control: no-store` by default on dynamic responses: hosted pages, the account page and admin API responses. Before, shared caches could store them. Static assets, discovery and JWKS stay cacheable.
- **Dependencies with known advisories** (none in the server's runtime dependencies):
  - Terraform provider: `golang.org/x/net` 0.58.0 → 0.62.0 (GO-2026-6603, -6610, -6611, -6612, -6617, -6860, -6866). Its `go` directive moves from 1.25.0 to 1.26.0, which x/net 0.62.0 requires.
  - Terraform provider and Go SDK: `toolchain go1.26.11`, so CI builds and tests with a standard library that has the net/http HTTP/2 fixes from go1.26.9. The Go SDK still supports Go 1.24.
  - Docs site: `webpack-dev-middleware` 7.4.5 → 7.4.6 (GHSA-g84c-rxfj-3j2c); `uuid` 8.3.2 → 11.1.1 under `sockjs` (GHSA-w5hq-g745-h8pq), through an override because sockjs 0.3.24, its last release, asks for `^8.3.2`.
  - Next.js SDK (dev): `nanoid` 3.3.16 → 3.3.20 (GHSA-2v37-7h3g-55p8).
  - Vue SDK (dev): `glob` 10.5.0 → 14.0.6 under `js-beautify` (GHSA-3g3m-2fjr-6pw4), through an override because even the latest js-beautify asks for glob `^13`, which the advisory still covers.
  - `deepmerge` (GHSA-gcqx-w48m-w2h4) has no fixed release. It is used only by Jest's config loader and the docs build's SVG loader, on this repository's own configuration, and is ignored with that reason in `osv-scanner.toml` and `docs/osv-scanner.toml` until 2027-05-16.

### Added

- **Threat model** (_Security → Threat model_, `docs/docs/security/threat-model.md`): assets, trust boundaries, data flows, STRIDE threats per boundary with the mitigation in the code and the residual risk, and a cryptographic inventory.
- **OWASP ASVS 5.0 Level 2 self-assessment** (_Security → OWASP ASVS Assessment_): all 253 Level 1 and 2 requirements with status, evidence and recommendation, also as CSV (`docs/static/security/asvs-5.0-l2-assessment.csv`). Result: 111 pass, 91 partial, 22 fail, 29 not applicable. The remaining gaps are listed in priority order.
- **`/admin/upgrade/health` reports realms with brute-force protection off** (a warning, never a failure).
- **The admin console warns** when a realm's brute-force protection is off, and when permanent lockout is set.
- **Signed images with SBOMs and provenance.** Every image `docker-publish.yml` pushes carries BuildKit SBOM and SLSA provenance attestations, a keyless cosign signature and a signed SPDX SBOM attestation. Each GitHub release gets the SBOM, the image digests and signed checksums attached. A `workflow_dispatch` dry run does all of this against a throwaway registry. How to verify: [Verifying Releases](docs/docs/security/verify-releases.md).
- **Scheduled checks:**
  - OWASP ZAP baseline and API scans (`dast-zap.yml`), also on PRs that change `src/**`;
  - the OpenID Foundation conformance suite, basic and config plans (`conformance.yml`);
  - a backup/restore drill and an upgrade test from the previous release (`restore-drill.yml`);
  - the OpenSSF Scorecard (`scorecard.yml`).
- **Landing site version.** On every release, a PR to the landing site updates the version it shows (`landing-version.yml`; needs the `LANDING_REPO_TOKEN` secret).

### Changed

- **New-realm defaults** (column defaults and every creation path; existing realms unchanged):

  | Setting                 | Before  | Now    |
  | ----------------------- | ------- | ------ |
  | `bruteForceEnabled`     | `false` | `true` |
  | `maxLoginFailures`      | `5`     | `10`   |
  | `failureResetTime`      | `600`   | `900`  |
  | `lockoutDuration`       | `900`   | `300`  |
  | `permanentLockoutAfter` | `0`     | `0`    |
  | `eventsEnabled`         | `false` | `true` |
  | `adminEventsEnabled`    | `false` | `true` |

  Defaults reviewed and deliberately not changed, with the recommendation for each, are listed in _Secure defaults_: `rateLimitEnabled`, `requireEmailVerification`, `mfaRequired`, `registrationAllowed`, `captchaEnabled`, client `requireConsent`, `webAuthnUserVerificationRequired`, `smtpSecure`, `adaptiveAuthEnabled`.

- **Importing a Keycloak realm** keeps `bruteForceProtected: false` when the export says so, and otherwise turns protection on with Idenplane's defaults (`failureFactor` still sets `maxLoginFailures`).
- **Docs:** the brute-force, session and event settings in _Configuration options_ and _API → Realms_ described Keycloak fields that Idenplane doesn't have (`bruteForceProtected`, `failureFactor`, `waitIncrementSeconds`, `ssoSessionIdleTimeout`…). They now list the real fields and defaults. The Terraform provider's descriptions of `lockout_duration` and `failure_reset_time` said minutes; they are seconds.
- **Migration** `20261116120000_secure_realm_defaults` changes the defaults of six `realms` columns. It updates no row.
- **The Docker image ships the PostgreSQL 16, 17 and 18 clients**, and the built-in upgrade picks the `pg_dump` and `pg_restore` matching the server's major version (`PG_BIN_DIR` overrides it). The image had only the 16 client, so on the Helm chart's bundled PostgreSQL 17 the upgrade's pre-validation always failed with a client/server mismatch. See _Deployment → Upgrading_.
- **Admin API responses no longer carry `Link: </api/v1/admin/...>; rel="successor-version"`.** No admin route is served under `/api/v1`, so the link pointed at a `404`. The `Deprecation` and `Sunset` headers are unchanged.
- Every GitHub Action is pinned to a commit SHA, with Dependabot keeping the pins current. `sync-dev-to-main.yml` grants `contents: write` only to its job. The WSL dev-setup job adds the NodeSource repository directly instead of piping a script into bash.
- The two e2e suites that use the real `pg_dump`/`pg_restore` fail instead of skipping when CI sets `REQUIRE_PG_TOOLS` and the tools are missing.
- **Pinned build inputs** (OpenSSF Scorecard _Pinned-Dependencies_):
  - the Next.js quickstart's Dockerfiles pin `node:24-alpine` by digest, like the root Dockerfile;
  - the conformance run pins the OpenID conformance-suite image and its nginx image by digest, and `run.sh` reads the suite release from `Dockerfile.suite`, so `SUITE_VERSION` can no longer be overridden;
  - Dependabot's docker entry now also covers `/examples/nextjs-quickstart` and `/scripts/ci/conformance`, so those digests keep moving;
  - the breaking-change check installs oasdiff 1.35.0 from its release tarball, checked against its SHA-256, instead of piping `install.sh` from oasdiff's main branch into bash;
  - the dev setup guide, README, CONTRIBUTING and `verify-dev-setup.sh` install with `npm ci`.
- **Gradle wrapper validation.** The Android SDK and android-quickstart CI jobs and the Android publish workflow check both `gradle-wrapper.jar` files against Gradle's published checksums before running them.
- **Property-based tests** with fast-check for the SCIM filter parser, redirect URI matching and HTML escaping (`*.property.spec.ts`, part of the normal Jest run).

### Fixed

- **API reference:** `openapi.yaml` gave the licence as Apache 2.0 (it is AGPL-3.0), a contact address that doesn't exist and a `/api/v1` server URL; it now points to SUPPORT.md and `http://localhost:3000`.
- **README:** the comparison table's idle memory now comes from the published benchmark instead of unsourced figures.
- **SCIM request bodies sent as `application/scim+json`** (Entra ID, Okta, OneLogin) are parsed. Only `application/json` was, so every SCIM create, replace and patch from a real client failed.
- **SCIM PATCH and Bulk read `Operations`**, the name RFC 7644 uses (lowercase `operations` still works), and PATCH op names are case-insensitive. Real clients' PATCH and Bulk requests were ignored or failed.
- **SCIM user PATCH honours `path`.** Simple and sub-attributes (`active`, `userName`, `name.givenName`…), `emails[type eq "work"].value`, no-path objects with dotted or nested keys, and `remove` all work, and `"True"`/`"False"` strings are read as booleans. Entra ID's `{"op":"Replace","path":"active","value":"False"}` did nothing before. Attributes with no column (`displayName`, `title`, enterprise extension…) are accepted and ignored instead of failing the request with a 500; unknown paths are a 400 `invalidPath`. A PATCH applies in full or not at all. _Guides → SCIM_ lists the supported paths.
- **SCIM group PATCH** adds, removes and replaces members in the forms Entra ID and Okta send (`members[value eq "<id>"]` with double quotes, and `remove` with a value list), and renames the group.
- **SCIM create honours `"active": false`** and refuses a missing `userName` with a 400.
- **SCIM responses use the 2.0 URNs** (`urn:ietf:params:scim:...:2.0:...`) instead of SCIM 1.0 ones, errors use the RFC 7644 error body with `scimType` (for example 409 `uniqueness` for a duplicate `userName`), `meta.location` is an absolute URL that includes the realm, and responses are sent as `application/scim+json`.
- **A SCIM filter that can't be parsed is a 400 `invalidFilter`**, not an empty list that a client reads as "no such user". Compound `and`/`or` filters, which were misread, are refused the same way.
- **SCIM Bulk** answers with `Operations` and each operation's own status and SCIM error, honours `failOnErrors`, and refuses `PUT`, `PATCH` or `DELETE` without an id.
- **SCIM discovery** (`ServiceProviderConfig`, `Schemas`, `ResourceTypes`) is also served under the realm base URL clients are configured with, and `/Schemas` and `/ResourceTypes` return a `ListResponse`. `ServiceProviderConfig` no longer claims ETag support.

## [0.9.1] - 2026-11-16

A maintenance release:

- all open GitHub Code Quality findings are resolved, which uncovered two real bugs: `idenplane upgrade` could restore the backup after a successful migration, and the Next.js example's session restore crashed on a read error;
- dependencies are updated, including NestJS 12.5 and `@peculiar/x509` 3.

No configuration or upgrade steps are needed when coming from 0.9.0.

### Changed

- **Dependencies updated.** None of these updates closes a known vulnerability: there were no open Dependabot alerts.
  - **`@peculiar/x509` 2.2.0 → 3.1.0.** It parses and generates the certificates for mTLS client authentication (RFC 8705), certificate-bound tokens and NHI certificates. Version 3 is ESM-only and loads through Node 24's `require(esm)`. It also rejects DER input that has data after the certificate. Every certificate Idenplane passes to it has already been parsed and re-encoded by Node's `X509Certificate`, so mTLS and NHI behaviour is unchanged. `@simplewebauthn/server` still uses x509 2 and its own copy of the ASN.1 libraries. A unit test now checks that the two versions stay separate in `node_modules` and don't share or duplicate the schema registry.
  - **Server:**
    - NestJS (`@nestjs/common`, `core`, `platform-express`, `testing`) 12.4.0 → 12.5.0. NestJS now caps multipart requests at 1000 parts by default.
    - `@simplewebauthn/server` 14.0.3 → 14.1.0.
    - `nodemailer` 10.3.1 → 10.5.0.
    - Dev tools: `prettier` 3.10.1, `supertest` 7.3.2, `typescript-eslint` 8.72.2.
  - **Admin console:**
    - `@tanstack/react-query` 5.107.1.
    - `axios` 1.21.1.
    - Dev tools: `vite` 8.3.8, `@vitejs/plugin-react` 6.3.0, `msw` 3.0.5, `@testing-library/user-event` 14.6.10, `typescript-eslint` 8.72.2.
  - **Java SDK:**
    - Jackson 2.22 → 2.23. `jackson-databind`, `jackson-core` and `jackson-annotations` are updated together.
    - The Maven wrapper uses Maven 3.10.1.
  - **Examples:**
    - The Next.js quickstart uses `next` and `eslint-config-next` 16.4.6.
    - The vanilla JS quickstart uses `idenplane-sdk` 1.1.0.

### Fixed

- **Next.js quickstart session restore no longer crashes on a read error.** `scripts/session-maintenance.mjs restore` piped `pg_restore`'s output into `psql` with `.pipe()`, which ignores errors on the source stream. A read error escaped as an unhandled `'error'` event and killed the process instead of reporting a failed restore. The restore now uses `stream/promises` `pipeline`. On any stream error it stops `pg_restore`, never commits the transaction, and fails with the usual "transaction was not committed" message. The underlying error is kept as its `cause`.
- **`idenplane upgrade` no longer restores the backup after a successful migration.** The CLI wrapped `prisma migrate deploy` and the post-upgrade health report in one `try`. Its `catch` is the "migration failed" path, which restores the pre-upgrade backup. So any error while checking or printing health after the migrations were applied would have restored the old backup over the upgraded database. Only a failed `prisma migrate deploy` now triggers the restore. A later failure reports that the migrations were applied, attempts no rollback, and exits with code 1.

## [0.9.0] - 2026-11-14

A security release that enforces admin roles. Until now most admin routes checked only that the caller was an admin: `view-only` admins could change everything, and `realm-admin` accounts were not limited to any realm (GHSA-424c-q96v-g3q7). Now:

- `view-only` admins can only read;
- realm-admins manage only the realms a super-admin assigns them, on the new **Admin Accounts** page;
- server-wide operations are for super-admins only;
- the admin console shows each admin only what their role may do.

Read _Before you upgrade_: realm-admins need their realms assigned.

**Before you upgrade:**

- **Assign realms to your realm-admins.** A `realm-admin` now manages only the realms a super-admin assigns to it. **After the upgrade, existing realm-admins have no realms**, so they can sign in but can't read or change any realm. Assign their realms right after upgrading: Console → **Admin Accounts**, or `PUT /admin/admin-accounts/{userId}/realms` with `{"realms": [...]}`. The master realm can't be assigned. Use `super-admin` for an admin who should manage every realm.
- **`view-only` admins lose change access.** Until now they could create, change and delete most things in every realm. They keep read access to every realm, except server-wide pages (plugins, upgrade, system version, metrics) and realm export, which are now super-admin only.
- **Scripts that use the admin JWT of a non-super-admin may now get `403`.** Give the account the right role or realm assignment. The admin API key is unchanged and keeps full access.

### Security

- **Admin roles are enforced on every admin route (GHSA-424c-q96v-g3q7).** Since 0.8.1 every admin route has required admin credentials, but most had no role check. A `view-only` admin could create, change and delete clients, roles, groups, organizations, NHI identities and more, and any admin could approve registrations. A global authorization step now runs right after authentication, on exactly the routes authentication covers, so new routes are covered by default:
  - reads (`GET`, `HEAD`, `OPTIONS`): any admin role, but a realm-admin only in its realms;
  - changes: `super-admin`, or a realm-admin in its realms;
  - server-wide routes, and any route without a recognisable realm parameter: `super-admin` only. These are creating, importing, exporting and deleting realms; plugins; upgrade; system version; metrics; migration imports; the setup wizard; and admin accounts;
  - reads that reveal secrets need change rights;
  - the admin's own account (`GET /admin/auth/me`, the realm list filtered to what you can read, sign-out) is open to every admin;
  - `@RequireAdminRoles` still applies, on handlers and controllers, and can only make a route stricter;
  - the registration admin routes under `/realms/{realm}/registration` follow the same realm rules.

  Roles and realm assignments are read from the database on every request. Taking a role away, removing an assignment or disabling an admin applies to the next request, even with a live token. A realm that doesn't exist answers `403` to anyone but a super-admin, so realm names can't be probed. A fitness test fails when an admin route has no resolvable policy. See [Admin Roles](https://docs.idenplane.com/getting-started/admin-roles).

- **Realm-admins are scoped to assigned realms.** A new `admin_realm_assignments` table stores them. A super-admin manages it through `/admin/admin-accounts` and the console's **Admin Accounts** page. A database trigger and the API both refuse the master realm, which would let a realm-admin grant itself `super-admin`. Assignments survive a realm rename and an overwriting realm import. They are never exported.
- **Ids in a realm route must belong to that realm.** With realm scope, `/admin/realms/A/...` must never reach another realm's data. Some routes checked only the realm in the path and then used the child id alone, so an admin could act on another realm's data through a realm it was allowed to manage. They now check the child id too, and answer `404` for an id from another realm:
  - updating or deleting a protocol mapper (`client-scopes/{scopeId}/protocol-mappers/{mapperId}`);
  - removing a user from a group;
  - setting a group's `parentId`, which would have let members inherit roles from another realm's group;
  - reading, updating, publishing, listing versions of, or restoring a theme;
  - deleting a SCIM attribute mapping;
  - the continuous-verification reads of a user's behavioral biometrics and risk summary, and the posture, behavioral-sample and network-context writes for a session.
- **Clearing login events or NHI audit logs is super-admin only**, so a realm-admin can't erase the audit trail of the realm it changes.
- **Realm-admins can manage users, and view-only admins can read them.** The users and theme routes required a role named `admin`, which doesn't exist, so they were super-admin only in practice. Deleting a user or a theme stays super-admin only.

### Fixed

- `GET /admin/auth/me` always answered `401`, because it was marked public and so never authenticated. It now returns the admin's roles and realm scope: `{ userId, username, kind, roles, superAdmin, readAllRealms, writeAllRealms, managedRealms }`.

### Changed

- The admin console reads the signed-in admin's role and scope:
  - it hides server-wide pages from everyone but super-admins;
  - it marks realms you can't change as **Read only**, and hides or disables their create, save and delete actions;
  - it shows a notice on any `403` instead of failing silently, without signing you out.

## [0.8.1] - 2026-11-14

A security release. It closes a critical authorization bypass of the admin API, which affects every release since 0.1.0. It also fixes the two vulnerabilities EQSTLab reported: the unauthenticated setup wizard, and the remaining fallback to `admin`/`admin` bootstrap credentials outside production. Upgrade as soon as you can, and read _Before you upgrade_.

**Before you upgrade:**

- **The setup wizard now needs an admin login.** Every `/setup-wizard/*` endpoint takes the Admin API credentials (an admin JWT or `x-admin-api-key`) and the `super-admin` role. Scripts that called it anonymously get `401`. The console page moved to `/console/setup` and asks you to sign in first. Once setup is completed or skipped, every wizard write answers `409`.
- **`ADMIN_PASSWORD` no longer defaults to `admin`.** This only matters for a first start on an empty database. Outside production, an unset value now gets a random password that the first start prints once in its log, and `admin` or a documented placeholder stops the start unless `ALLOW_INSECURE_ADMIN_PASSWORD=true`. Existing admins and passwords are not changed.

### Security

- **The setup wizard was reachable without authentication (GHSA-2463-97f9-hw7j, reported by EQSTLab).** The `/setup-wizard/*` endpoints sat outside `/admin`, so no guard applied to them, and the service never checked whether setup was already done. Anyone who could reach an instance could read the wizard state, use the SMTP test, skip or reset the wizard, and complete it to create a new realm with a super-admin user of their choosing. Now:
  - every wizard endpoint, `status` and `state` included, requires the same credentials as the Admin API and the `super-admin` role (a new `@RequireAdminAuth()` metadata makes `AdminApiKeyGuard` enforce off the `/admin` prefix; the guard never got weaker);
  - once the wizard is completed or skipped, `admin-account`, `realm-settings`, `smtp-config`, `smtp/test`, `client`, `sdk-generated`, `complete`, `skip` and `reset` answer `409 Conflict` ("Setup is already complete");
  - each write runs in a transaction that locks the wizard state row and checks it is still open, so two concurrent `complete` calls create one realm and the other gets `409`, and completing is all-or-nothing;
  - `reset` only clears the answers of a wizard still in progress, never realms or users, and is refused after setup;
  - `state` and the write responses are built from an allowlist: never the admin's password hash or a client secret, and the SMTP password only as the placeholder;
  - the unused `WizardRequiredGuard` is removed.
    The console's wizard moved inside the signed-in routes (`/console/setup`; `/setup` redirects there), checks with the server first, and says setup is already complete instead of showing the form.
- **Admin actions could be reached without credentials (GHSA-cxj4-xh78-x373; affects 0.1.0 to 0.8.0).** `AdminApiKeyGuard` only enforced admin credentials when the request path began with `/admin`, compared case-sensitively. Two kinds of admin actions were open as a result:
  - **The admin API through a differently cased path.** Express matches routes case-insensitively, so such a request reached the admin handlers while the guard let it through. Handlers without a role requirement (most of the admin API) then ran with no authentication.
  - **The registration admin actions (0.3.0 to 0.8.0).** They live under `/realms/{realm}/registration`, not `/admin`, so their explicit `@UseGuards(AdminApiKeyGuard)` did nothing. Anyone could list pending registrations, approve or reject them, and list, create, change or delete the realm's registration fields.

  The guard now enforces admin credentials when any of these holds: the path, in lower case, is under `/admin`; the matched controller is declared under `admin`; the route has `@RequireAdminAuth()`; or the route names `AdminApiKeyGuard` in `@UseGuards`. `@Public()` routes, including the public registration routes, stay open. Admin events are recorded for differently cased writes too.

- **No more `admin` / `admin` bootstrap credentials (GHSA-jfx3-gv42-6qwv, reported by EQSTLab).** 0.7.0 refused a weak `ADMIN_PASSWORD` in production, but any other `NODE_ENV` (including `npm run start:prod`, which sets none) still created the first admin as `admin` / `admin` when `ADMIN_PASSWORD` was unset. Now the first admin never gets a known password: unset outside production, a random 32-character password is generated and printed once, only by the instance whose seed was stored (a configured password is never logged); `admin`, `password`, `changeme`, `change_this_password` and `.env.example`'s `REPLACE_ME_WITH_A_STRONG_PASSWORD` are refused everywhere unless `ALLOW_INSECURE_ADMIN_PASSWORD=true` outside production. Production's rules are unchanged, and also refuse the `.env.example` placeholder. `GET /admin/auth/demo-info` no longer falls back to `admin` either. The E2E suite sets explicit test credentials. The docs no longer mention a default password.

## [0.8.0] - 2026-11-14

A security and features release. Custom authentication flows now run at login, with email-code, sign-in-link and social steps. OAuth clients and NHI identities can authenticate with TLS client certificates (RFC 8705), and their access tokens can be bound to the certificate. Secrets that were stored in plaintext are encrypted at rest, and the key can be rotated. The release also closes a CAPTCHA bypass, a clickjacking gap on the hosted pages, unauthenticated device authorization for confidential clients, and leaks of secrets through admin responses, admin events and request logs. Realm export and import now keep every security setting. PostgreSQL 16 or later is the only supported database. Read _Before you upgrade_: this upgrade can't be rolling.

**Before you upgrade:**

- **Stop the old version before 0.8.0 starts, and back up first.** On its first start 0.8.0 encrypts stored secrets that older versions can't read: identity-provider client secrets, LDAP bind passwords, audit-stream headers, SSO secrets, token signing keys and TOTP seeds. Old and new versions must not run side by side.
  - **Kubernetes:** Helm chart 0.4.0 uses `strategy.type: Recreate` by default.
  - **Docker Compose:** `docker compose down`, then `up`.
  - **Before upgrading:** back up the database, `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT`. Without that key the encrypted secrets can't be recovered. Going back to 0.7.0 after the first start needs the database backup.
- **PostgreSQL 16 or later is the only supported database.** MySQL and SQLite never ran, and the docs no longer list them.
- **CAPTCHA is enforced when a realm turns it on.** Registration then needs a valid token from the realm's provider, and a realm with CAPTCHA on but no site key or secret refuses registrations (`503`). The `captchaProvider` query parameter is ignored.
- **Hosted pages can't be shown in an iframe** (`frame-ancestors 'none'`). Applications that embed the login or registration page must use a redirect or a popup.
- **Confidential clients must authenticate at the device authorization endpoint** (`…/protocol/openid-connect/auth/device`), as they already do at the token endpoint. An unknown or disabled client gets `401 invalid_client` instead of `404`.
- **Realm exports use format `version: 2`.** Version 1 files still import. Older servers can't import version 2 files.
- **Migrations run on start.** They add the tables and columns for flow bindings, client certificates, certificate-bound tokens, NHI certificate credentials, the encryption key check and maintenance tasks. They also rename `organization_invitations.token` to `token_hash`. A background task then masks secrets in older admin events.

### Added

- **The certificate listener serves the session events WebSocket.** `MTLS_LISTEN_PORT` now upgrades `/ws/events` (that exact path; any other upgrade is `404`), so a client holding a certificate-bound access token can open the WebSocket over mutual TLS without a TLS-terminating proxy. The gateway reads the peer certificate from the TLS socket, as the HTTP endpoints on the listener do, and refuses a bound token over another certificate or none with `401`. The main port and the listener share one WebSocket server, and attaching a server twice registers one handler. On shutdown open sockets get a `1001` close frame and the listener ends any upgraded socket left, so an open WebSocket no longer keeps the process from stopping. See _mTLS Client Authentication_.
- **Email-code, sign-in-link and social steps for custom auth flows.** A bound flow can now use three more step types; the validator accepts them and the runtime runs them, all behind `AUTH_FLOW_RUNTIME_ENABLED` as before. `email_otp` (a second factor) emails a code to the identified user's verified address: only a keyed hash is stored, bound to the login transaction, each guess is counted before a constant-time comparison, a code works once and expires within the transaction, and sends and guesses are limited per transaction and per user. `magic_link` (identifying) emails a sign-in link that works only in the browser that asked for it, while that login is in progress; opened anywhere else (another browser, a mail scanner) it shows an error and changes nothing. It reuses the magic-link table, limits and email template, answers the same for unknown addresses, and the standalone `/magic-link/verify` never accepts it. `social` (identifying) signs in at a realm identity provider named by `providerAlias`, which must exist and be enabled; the provider's callback finishes the step only in the transaction and browser that started it, once, and the client's `state` and PKCE are kept. After identification a social step never creates an account and refuses another user's. A flow sign-in's `acr` is computed from the kinds of step passed: a second factor of a different kind than the identifying step makes MFA, so a link plus an emailed code (one mailbox), or a password plus a social sign-in, stays at the password level. `amr` is `otp` for an emailed code and a sign-in link, and empty for a social sign-in. New hosted pages `email-otp` and `magic-link` in both built-in themes. See _Custom Auth Flows → Email, link and social steps_. No migration.
- **`ENFORCE_ACR_ON_FRESH_LOGIN`, off by default.** With `true`, a fresh sign-in honours what the authorization request asks of `acr`. `/auth` relays the `claims` parameter, and the built-in login forms carry `acr_values` and `claims` (custom themes should add these two hidden fields, as `login.hbs` does). An `acr` requested as an Essential Claim is then mandatory, like a client's `requiredAcr`: the user answers their second factor or enrols one, and a level the sign-in cannot reach (a passkey level on a password sign-in, or only unknown values) ends with `unmet_authentication_requirements` instead of a code at a weaker level. SSO with `prompt=none` answers `interaction_required` when the session is weaker, and a bound flow treats the essential `acr` as mandatory too. `acr_values` stays voluntary.
- **Groundwork for client certificates (RFC 8705 mTLS), off by default.** New `MTLS_*` settings (see _Environment Variables_) add an optional HTTPS listener and support for a certificate forwarded by a TLS-terminating proxy. The listener asks each client for a certificate and serves only the OAuth endpoints a client needs. The proxy header counts only from addresses in `MTLS_TRUSTED_PROXY_CIDRS`, which refuses `*`, `0.0.0.0/0` and `::/0`. From any other peer the header is rejected with `400 invalid_request`, or stripped when `MTLS_PROXY_UNTRUSTED_HEADER_ACTION=strip`. Invalid settings stop the server at startup.
- **OAuth client authentication with TLS client certificates (RFC 8705), off by default.** A client can authenticate at the token, introspection and revocation endpoints with `tls_client_auth` (a certificate from one of the realm's CAs that matches the client's one subject DN or SAN rule) or `self_signed_tls_client_auth` (a certificate registered for the client). It works only with `MTLS_ENABLED=true` and the realm's new `mtlsClientAuthEnabled`; otherwise such a client gets `401 invalid_client`. Clients gain `tokenEndpointAuthMethod` (an explicit `client_secret_basic` or `client_secret_post` now accepts only that method; unset keeps today's behaviour) and the `tlsClientAuth*` rules. New admin endpoints manage a client's certificates (`…/clients/:clientId/tls-certificates`), a realm's trust anchors (`…/tls-trust-anchors`) and its deny-list (`…/tls-revoked-certificates`). Certificate paths are validated in the application: CA flag, `keyCertSign`, path length, `MTLS_MAX_CHAIN_DEPTH`, `clientAuth` usage, and refusal of `nameConstraints` and unknown critical extensions. `MTLS_AUTH_FAILURE_LIMIT_PER_MINUTE` failures per certificate answer `429 slow_down`. Discovery lists the two methods and `mtls_endpoint_aliases` (from `MTLS_BASE_URL`) only for realms that turn them on. See the new _mTLS Client Authentication_ guide. A migration adds two realm flags and seven client columns, all defaulting to off or empty, and three tables: `client_tls_certificates`, `realm_tls_trust_anchors` and `tls_revoked_certificates`.
- **Certificate-bound access tokens (RFC 8705 §3), off by default.** A client with the new `tlsClientCertificateBoundAccessTokens` setting gets access tokens carrying `cnf: {"x5t#S256": …}`, the thumbprint of the certificate it presented at the token endpoint, with any grant and any authentication method. Without a certificate its token request is `401 invalid_client`. `cnf` is set after protocol mappers and plugins, which cannot change or remove it. A confidential client's refreshed token is bound to the certificate presented at the refresh; a public client's refresh token is bound too, and refreshing it with another certificate is `400 invalid_grant`. Introspection returns `cnf`. Userinfo, the session events WebSocket and admin bearer authentication accept a bound token only with its certificate (from the certificate listener or a trusted proxy), otherwise `401 invalid_token` with a `WWW-Authenticate: Bearer` challenge. Discovery advertises `tls_client_certificate_bound_access_tokens: true` for realms with certificate authentication on. Clients without the setting are unchanged. The JavaScript SDK's `verifyToken` takes `{ certificate }` (DER) or `{ certificateThumbprint }` and rejects a bound token without a matching certificate; `computeX5tS256` is exported. A migration adds `refresh_tokens.cnf_x5t_s256`.
- **Explicit auth-flow bindings.** A realm can bind a browser flow (`browserFlowId`) and each client can override it, through `GET`/`PUT /admin/realms/{realm}/auth-flows/bindings` or the new _Flow bindings_ panel on the admin console's Auth Flows page. A per-realm switch (`authFlowsEnabled`, off by default) and the server flag `AUTH_FLOW_RUNTIME_ENABLED` gate them. They take effect at login with the flow runtime (below); the console notes when the server runs without it. `POST …/auth-flows/{id}/validate` checks a stored flow, and flows now carry a `version` that increments on every update. A migration adds `realms.browser_flow_id`, `realms.auth_flows_enabled` and `authentication_flows.version`. `isDefault` is deprecated and never used for binding.
- **NHI identities authenticate with their own certificates (RFC 8705), off by default.** A device or workload gets an OAuth client with `POST /admin/realms/{realm}/nhi/{id}/oauth-client` (`GET` and `DELETE` too): confidential, `client_credentials` only, no secret and no service account, always issuing certificate-bound tokens. It authenticates at the realm's token endpoint with `self_signed_tls_client_auth` or `tls_client_auth` against the identity's certificate credentials. Credentials gain `tlsAuthMode` (`SELF_SIGNED` pins a certificate by `x5t#S256`; `PKI` names one subject or SAN rule for certificates from the realm's trust anchors) and a computed `status` (`active`, `grace`, `revoked`, `expired`, `not_yet_valid`, `disabled`, `identity_inactive`); only `active` and `grace` authenticate. Rotating a certificate credential keeps the old one working for an overlap (`overlapSeconds`, else the policy's new `rotationOverlapSeconds`, default 24 hours), in one transaction, with at most 10 live certificates per identity. Their tokens name the credential that accepted the certificate (private claims `nhi_cid`, and `nhi_crt` with a PKI certificate's issuer and serial, protected from mappers and plugins). Introspection skips the user lookup and checks that exact credential: revoking it, or the end of its rotation grace period, ends its tokens at once, as does a deny-list entry by thumbprint or by issuer and serial. Each certificate authentication updates the credential's `lastUsedAt` and `requestCount` and writes an NHI audit entry (`ACCESS_GRANTED` or `ACCESS_DENIED`), without delaying the response. It needs `MTLS_ENABLED` and the realm's `mtlsClientAuthEnabled`, and the identity must be `ACTIVE`. See _Devices and workloads_ in the mTLS guide. A migration adds `clients.nhi_identity_id`, `nhi_credential_policies.rotation_overlap_seconds` and, on `nhi_credentials`, `realm_id` (backfilled from the identity), `tls_auth_mode`, `cert_thumbprint_s256` (backfilled from stored PEMs), certificate metadata, PKI rule columns, `superseded_by_id` and `rotation_grace_until`. Database triggers keep a client and its identity, and a credential and its identity, in the same realm.
- **Encryption key rotation.** `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT` can now be changed without losing the stored secrets. Set the new values, and the old ones as `WEBHOOK_SECRET_KEY_PREVIOUS` and `WEBHOOK_ENCRYPTION_SALT_PREVIOUS` (either one defaults to the current value). The previous key only decrypts; everything is encrypted with the current key.
  - **On start**, under the existing database lock, Idenplane:
    1. checks that the key check row decrypts with the old key;
    2. reads every encrypted value;
    3. re-encrypts with the new key, in batches with compare-and-set writes, each value still under the old key: realm, identity provider, LDAP, audit stream, SSO, signing-key, webhook, NHI, SMS-phone and TOTP secrets;
    4. moves the key check row to the new key, last. It then logs `Key rotation complete` with both key ids; remove the previous variables then.
  - **Refusals.** A previous key that is not the key in use refuses the start before anything is written. So does a value that decrypts with neither key; the error names each one. `STORED_SECRETS_ACCEPT_UNREADABLE=true` (one start) leaves such values in place and logs them.
  - **Interruptions.** A rotation cut short resumes on the next start, and a second run writes nothing.
  - **Duration.** About 5,000 TOTP or SMS factors per second were measured, roughly 3 to 4 minutes per million.
  - **What is lost.** Pending one-time codes and flow sign-in links are hashed with the current key, so they must be requested again after a rotation. SMS send limits start a new window.
  - **New ciphertext format.** Values encrypted from this version on are `ek1.<key id>.<base64>`, with the key id (derived from the key, never the key itself) bound as authenticated data. Values written by earlier versions still decrypt, and are rewritten in the new format only when they are rotated. As with the encryption-at-rest change above, an older version cannot read these values.
  - **Charts and docs.** The Helm chart gains `secrets.WEBHOOK_SECRET_KEY_PREVIOUS` and `secrets.WEBHOOK_ENCRYPTION_SALT_PREVIOUS`, never generated. See _Production → Rotating the encryption key_.
  - **`npm run backfill:encrypt-realm-secrets`** leaves values in the new format alone.
- **Custom auth flows now run at login, off by default.** With `AUTH_FLOW_RUNTIME_ENABLED=true`, a realm's `authFlowsEnabled` switch on and a flow bound to the realm or the client, the hosted login runs that flow's `password`, `ldap`, `totp` and `webauthn` steps through the existing login, second-factor and passkey endpoints, so themes keep working. Each login is a server-side transaction (`pending_actions` rows of type `authn_txn`, cookie `IDENPLANE_AUTHN_TXN`). It lasts 10 minutes and pins the flow's id and version; a changed flow restarts the login. A restart goes back through `/auth` with the original request, so the binding, single sign-on and `prompt` apply again. It is the only source of the OAuth request (form fields are ignored) and is claimed once at the end. The cookie value changes once the user is identified. Fallbacks run only when a step fails, never after a lockout or an error, and a step after identification cannot switch user. The session's `acr`/`amr` come only from the steps passed, and a bound login is never weaker than the built-in one for the same user and client: a missing second factor or passkey step is added, or the user enrols in MFA. A missing or invalid binding shows a `503` page and never falls back. Where a login is bound, the built-in sign-in paths cannot create a session: a social (identity-provider) sign-in is refused with a themed `403` page before any second factor is asked for. An SSO session serves a bound client only if it meets what the flow requires of that user, with the flow's conditions evaluated for them (a condition on `risk.level` counts as holding); otherwise the user signs in again (`interaction_required` with `prompt=none`). The built-in themes hide the password form on a passkey step without a password fallback (`passkeyOnly`). See _Custom Auth Flows → Running Flows at Login_. No migration.

### Security

- **Request logs no longer record secrets carried in URLs.** The access log wrote each request's full URL, including the organization invitation token in `…/invitations/{token}/accept` and query values such as `token`, `code`, `client_secret` and `SAMLResponse`. These are now written as `[REDACTED]`. The URL is scanned as plain text, so a hostile URL can't slow the logger.
- **Organization invitation tokens are stored only as a hash, and no longer leave the server after creation.** Since 0.2.0 the `token` column held a SHA-256 of the token, but `GET …/organizations/{slug}/invitations` returned that hash, and 0.1.0 rows still held raw tokens. The column is now `token_hash`. The list no longer returns it. The create call still returns the raw token, once, for the invitation link. The token of `POST …/invitations/{token}/accept` is replaced by `[REDACTED]` in the admin event path. Accepting now claims the invitation with a compare-and-set, so two concurrent accepts of one token cannot both succeed, and an empty or over-long token is refused without a lookup. **Migration:** the column and its unique index are renamed, keeping the stored hashes, so pending invitations stay valid. Rows created before 2026-03-27 (0.1.0, raw tokens, all long expired since invitations last 72 hours) get their token replaced by its SHA-256 in SQL.
- **Secrets recorded by older admin events are removed.** The admin event trail (`admin_events.representation`) kept request bodies with only some fields redacted, so rows written by earlier versions can hold, in plaintext:
  - LDAP bind credentials, audit stream headers and organization SSO connection secrets (until the previous change);
  - email and SMS provider credentials and the CAPTCHA secret keys (from 2026-03-24 to 2026-08-01);
  - webhook signing secrets and NHI private keys (still recorded until now);
  - SCIM user passwords (SCIM writes were recorded without any redaction).

  A one-off task now masks them in place, using the same redaction every new event goes through. It runs after the server has started, in batches of 1,000 rows by primary key, each in its own transaction under a database lock, and rewrites only the rows that change. Progress is kept in a new `maintenance_tasks` table: a restart resumes where it stopped, several replicas share the work, and once it has finished later starts skip it. Login events and webhook event and delivery payloads were checked; they never stored such secrets.

  New admin events are redacted for every writer, not only the admin API interceptor, and at any depth, not only top-level keys. `secret` and `privateKeyPem` join the redacted fields, and are also hidden from request logs. A SCIM PATCH operation on `password` has its value redacted.

  **Migration:** adds the `maintenance_tasks` table.

- **Two admin API responses leaked sensitive data.** The setup wizard's endpoints returned the first administrator's password hash (`adminPasswordHash`). `GET /admin/realms/{realm}/user-federation/{id}` returned the whole realm record with the federation, including its settings and encrypted secrets. Both responses now leave these out.
- **A realm's CAPTCHA setting is now enforced on self-registration.** Before, `captchaEnabled` was not enforced anywhere. `POST /realms/{realm}/registration/register` verified a token only when the caller added `?captchaProvider=` **and** sent `captchaToken`, so a bot skipped the check by leaving out either one; with no `RECAPTCHA_SECRET_KEY` or `HCAPTCHA_SECRET_KEY` set, verification passed; and the hosted registration form had no CAPTCHA at all. Now both entry points run one server-side check (`CaptchaService.verifyForRealm`) before anything is looked up or created. The provider and keys come only from the realm, and the realm's encrypted secret is used, with the environment variable as a fallback only when the realm has none. The check fails closed. A missing token is `400 CAPTCHA required`. A refused token, a reCAPTCHA v3 token with another action than `register` or a score under `captchaScoreThreshold`, or a reCAPTCHA response without a score (a v2 key) is `400 CAPTCHA verification failed`. An incomplete realm configuration, or a provider that is unreachable or slower than 5 seconds, is `503`. The user's IP is sent as `remoteip`, and for hCaptcha the realm's site key as `sitekey`. Provider error codes are logged, no longer returned. The hosted form also requires the hostname of `BASE_URL` (the API does not, since its callers host the widget on their own domains). The built-in `idenplane` and `midnight` register pages render the hCaptcha checkbox or run reCAPTCHA v3 on submit, and that page's CSP admits exactly the provider's origins, only while CAPTCHA is on. See the new _Self-Registration and CAPTCHA_ guide. **Before you upgrade:** a realm with `captchaEnabled: true` but no provider, site key or secret now refuses every self-registration with `503`; complete or turn off its CAPTCHA settings. API clients of such a realm must send `captchaToken` (reCAPTCHA v3 with the action `register`). The `captchaProvider` query parameter and `RECAPTCHA_SCORE_THRESHOLD` are no longer read. Custom `register.hbs` templates must render the widget from the new `captcha` value, as the built-in ones do. No migration.
- **Hosted pages can no longer be framed.** The login, registration, consent, account and device pages send their own Content-Security-Policy, which replaced helmet's and so dropped its `frame-ancestors`, `object-src` and `base-uri`, leaving them open to clickjacking. Their policy now includes `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'` and `script-src-attr 'none'`. `form-action` stays off on these pages: browsers apply it to the redirect after a form POST, which would block the login's redirect to the client's `redirect_uri`. **Before you upgrade:** an app that shows the hosted pages in an iframe must open them in a top-level window or popup instead.
- **The realm API no longer returns CAPTCHA secret keys.** `recaptchaSecretKey` and `hcaptchaSecretKey` came back as their stored ciphertext; they now come back as the hidden-value placeholder `••••••`, like the SMTP password, and sending the placeholder back on create or update keeps the stored key. A value typed after the placeholder is `400`.
- **The device authorization endpoint authenticates confidential clients** (RFC 8628 §3.1). `POST …/protocol/openid-connect/auth/device` accepted any `client_id` without its credentials, so anyone who knew a confidential client's id could start device flows as that client. It now authenticates clients exactly as the token endpoint does: secret in the body, HTTP Basic, or a client certificate. A public client still sends only its `client_id`. **Before you upgrade:** confidential device clients must send their credentials to this endpoint, as they already do at the token endpoint. An unknown or disabled client now gets `401 invalid_client` instead of `404`.
- **Realm export and import no longer drop security settings.** The export copied only a hand-picked subset of fields, and the import created the realm from that subset. A realm moved this way silently lost its sign-in protection: email verification, WebAuthn and SMS MFA, OTP settings, adaptive authentication and risk thresholds, the session limit, rate limits, CAPTCHA, registration restrictions, impersonation limits, mTLS client authentication, auth flows and their bindings, and each client's step-up, token endpoint authentication, `tlsClientAuth*` rules and certificate-bound tokens. Group role mappings, service-account roles, TLS trust anchors, the certificate deny-list and client certificates were lost too. The export (format `version: 2`) now carries every realm and client setting and the other configuration tables. An allow-list next to the code, checked against `prisma/schema.prisma` by a test, makes every new column either exported or explicitly excluded with a reason. A failed import used to leave a half-created realm, and `overwrite` deleted the old realm before the new one was known to be valid. The import now runs in one transaction, so a failure leaves nothing behind and keeps the old realm. **Before you upgrade:** realms you already moved with an export file kept their defaults for the missing settings. Check them, or export and import them again after upgrading.
- **The SAML request cookie no longer carries the request.** `IDENPLANE_SAML_REQUEST` held the AuthnRequest, ACS URL included, as unsigned base64 JSON. The request now waits server-side for 10 minutes and the cookie is an opaque token.
- **An SSO session answers a SAML request only if it may serve the realm.** Where the realm is bound to a custom flow, the session must be as strong as the flow requires of its user, as for an OAuth client; a misconfigured binding serves no one.
- **Federated sign-in refuses an identity provider's answer without a subject**, which would have linked every such answer to the same account, and refuses a callback for a provider disabled after the redirect.
- **Secrets that were stored in plaintext are now encrypted at rest**, with the key from `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT` that already encrypted the realm SMTP, CAPTCHA, email/SMS provider and webhook secrets. Newly encrypted: identity provider client secrets (OIDC and social), LDAP federation bind credentials, audit log stream HTTP header values, the secret-named keys of organization SSO connection configs (`clientSecret`, `password`, `privateKey`, `…Token`, `apiKey`…), realm signing keys, TOTP seeds and the setup wizard's SMTP password (which was also copied into the realm unencrypted). Each is decrypted only where it is used: the broker's token request, the LDAP bind, audit stream delivery, token and SAML signing, and TOTP checks. The admin API returns these secrets as `••••••`, as it does the realm secrets, and `••••••` sent back on an update keeps the stored value; the identity provider and LDAP API responses used to return the secret itself. The admin event trail no longer records LDAP bind credentials, audit stream headers or SSO connection secrets. Realm exports with `includeSecrets` carry them decrypted and the import encrypts them with its own key, as for the other encrypted secrets. A new `encryption_key_check` table lets every start prove the key is the one the secrets use: with another key, Idenplane **refuses to start** instead of reading ciphertext as plaintext or encrypting it again. Decryption now requires the full 128-bit GCM tag. See _Production → Encryption at rest_. **Before you upgrade:** back up `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT` with the database; from this version they protect signing keys and TOTP seeds too, and can only be changed by rotating them (see _Added_). The first start of this version encrypts the existing plaintext values in place. Several replicas or workers of this version may start at once (the work runs under a database lock and is done once), but **do not run the previous version beside it**: an older process cannot read what this version encrypts, so its token signing, TOTP checks, LDAP binds and broker sign-ins would fail. Stop the old version first (scale to zero, or a `Recreate` deployment strategy) instead of a rolling update. Going back to the previous version after the first start needs the pre-upgrade database backup (the upgrade rollback restores it). In production the start refuses to run without a configured key. If the first start reports that stored secrets which look encrypted do not decrypt, restore the previous key; set `STORED_SECRETS_ACCEPT_KEY=true` for one start only if you know the key is right. `npm run backfill:encrypt-realm-secrets` is no longer needed.

### Changed

- **A password posted on a passwordless flow step no longer ends the sign-in.** On a bound flow's passkey or social step without a password fallback, a custom theme that ignores `passkeyOnly` and `passwordFormHidden` still shows its password form, and submitting it ended the login transaction with "This sign-in step was not expected". Now the password is not checked, nothing about the transaction changes and no failure is counted, and the user is sent back to the same step with "This step signs in with a passkey. Use your passkey to continue." (or the identity-provider equivalent). Every other submission for the wrong step still ends the transaction.
- **Custom themes are checked for the password-form flags.** When the server loads the themes, a theme whose own `login.hbs` reads neither `passkeyOnly` nor `passwordFormHidden` (the template is parsed, comments don't count) is logged with a warning, and `GET /admin/realms/themes` returns it in each theme's new `warnings` list, shown on the realm's **Theme** tab in the admin console. A theme that inherits its parent's `login.hbs` gets the parent's result. Warnings never stop a theme from loading. See the new _Custom Themes_ guide, which documents the login template context.
- **The midnight theme's registration page shows the terms-of-service checkbox and custom attributes.** Without them a realm with a terms URL, or a required registration attribute, could never register under that theme. It now matches the idenplane theme, including the approval notice.
- **The admin console's sign-up link opens the hosted sign-up page.** The new public console route `/console/register/{realm}` sends the browser to the realm's hosted, themed page (`/realms/{realm}/register`), keeping the query string (so `client_id`, `redirect_uri` and the other OAuth parameters reach the page). The hosted page is now the only sign-up implementation, with one CAPTCHA and Content-Security-Policy story: it renders the realm's provider, admits that provider's origins on that page only, and handles terms and custom attributes. The console's unrouted `PublicRegistrationPage` and `CaptchaWidget` are removed: they read the realm through the admin-only API and ran under the console's `script-src 'self'` policy, which blocks the provider's script. _Registration Settings_ shows the link while self-registration is on.
- **Realm CAPTCHA settings are validated.** Creating or updating a realm with `captchaEnabled: true` is now `400` without a `captchaProvider` of `recaptcha` or `hcaptcha`, without that provider's site key, or without its secret key (in the realm or `RECAPTCHA_SECRET_KEY` / `HCAPTCHA_SECRET_KEY`). Any other `captchaProvider` value is `400` too. An update is checked only when it changes a CAPTCHA field, against the stored values for the fields it leaves out, so other edits to an older realm still go through.
- **Auth-flow validation accepts `email_otp`, `magic_link` and `social`.** Only `consent` is still refused with `unsupported_type`. A `social` step needs `providerAlias` (`config_missing_key`), naming an enabled identity provider of the realm (`provider_not_found`). The provider is checked again at every login, so deleting or disabling it makes the binding fail closed with the `503` page. `email_otp` takes `otpLength` (6 or 8) and `expirySeconds` (60–600), `magic_link` takes `expirySeconds`. The admin console's step palette no longer marks these steps _coming_, offers _Magic Link_, and its email-code length choices match the server (6 or 8).
- **Passkey sign-in finishes like a password sign-in.** It now goes through the same completion (`LoginFlowService.finishLogin`) and the same risk gate: a blocked sign-in gets no session, and a risk step-up is met by the passkey itself. "Remember me" applies to it, and the login page's passkey script sends `prompt` (and, with `ENFORCE_ACR_ON_FRESH_LOGIN`, `acr_values` and `claims`) from the form.
- **On a bound login, the login page shows only the identity providers of the current step**, and hides the password form for a social step without a password fallback (`passwordFormHidden`; `passkeyOnly` is unchanged).
- **Stricter auth-flow validation.** Creating or updating a flow now returns `400` with every problem as `errors: [{path, code, message}]`. A flow must have 1–20 steps and use only `password`, `ldap`, `totp` or `webauthn` steps; `social`, `email_otp`, `magic_link` and `consent` are refused until the runtime supports them. Its first step must identify the user, be required and have no condition. Fallbacks must be acyclic, must not leave steps unreachable, and identifying steps may only fall back to identifying steps. Conditions may read only whitelisted fields, and each step's `config` is checked per type. Existing flows are not changed; use `…/validate` to check them. The admin console now starts new flows with a password step, because an empty flow is no longer valid.
- **Deleting a bound auth flow is refused.** `DELETE …/auth-flows/{id}` returns `409` with the realm and client bindings while the flow is bound. Before, deleting it silently unbound clients; the database reference is now `ON DELETE NO ACTION` instead of `SET NULL`. `PUT …/assign-client/{clientId}` now binds the flow in the path, returns `400` if the body names another flow or the flow fails validation, and returns `404` for a flow or client outside the realm. Clearing an assignment moved to `DELETE` on the same path.
- **One client authentication for the token, introspection and revocation endpoints.** These endpoints had separate copies of the same checks and now share one. Responses are unchanged except on introspection and revocation. There, HTTP Basic sent together with `client_secret`, or with a `client_id` naming another client, is now `400 invalid_request`, as on the token endpoint. A malformed Basic header there is now `401 invalid_client`; before, it was ignored. HTTP Basic now also works there when the body repeats the same `client_id`; before, a body `client_id` made the endpoints ignore the Basic credentials.
- **Internal refactor of the sign-in code, no behaviour change.** The password sign-in's risk, email-verification and password-expiry checks (`PrimaryAuthGatesService`), the second-factor check (`SecondFactorVerifier`), what follows a completed sign-in (`PostAuthService`) and SSO session creation (`SessionIssuer`) are now separate services. `SessionIssuer` is the only code that creates an SSO session; a lint rule enforces it. New end-to-end tests pin the password, TOTP, recovery-code, SMS and passkey sign-ins, consent, the account gates, risk, single sign-on and `prompt` handling.
- **`SessionIssuer` checks the flow binding.** It refuses a session from the built-in sign-in paths where the binding resolver says a login is bound to a flow (or misconfigured), and accepts a flow session only for a finalised transaction of the flow and version bound at that moment. The built-in first-factor continuation (`LoginFlowService.continueAfterPrimaryAuth`, used by federated sign-in) runs the same check first. Nothing changes while `AUTH_FLOW_RUNTIME_ENABLED` is unset or the realm's `authFlowsEnabled` is off.
- **Certificate credentials of NHI identities hold a certificate only.** Creating a `CERTIFICATE` or `MTLS` credential with `privateKeyPem`, or with a key inside `certificatePem`, is now `400`; the device keeps its private key. `certificatePem` must be exactly one valid certificate. API keys and other credential types are unchanged.
- **Rotating an NHI API key that was already rotated is `409`.** It collided on the replacement's name and answered `500`; rotate the replacement instead.
- **Every NHI query is scoped by realm.** Credential, identity and policy reads and writes now name the realm, not only the row id, and the rotation scheduler skips credentials already rotated.
- **Realm export format `version: 2`.** `GET /admin/realms/{realm}/export` returns every realm and client setting. It also returns authentication flows and their bindings (by name), group role mappings, client service accounts with their roles, TLS trust anchors, the deny-list, client certificates, SAML service providers, LDAP federation, custom attributes, registration fields, organizations, webhooks, audit log streams, ABAC and continuous-risk policies, consent categories, theme builder themes, SCIM mappings, service accounts, NHI credential policies and proxy applications. References use natural keys (flow name, `clientId`, scope name, role name + `clientId`, group name, username). Clients of NHI identities are left out and listed under `omitted`. Signing keys, user credentials, sessions, tokens and event logs are never exported. With `includeSecrets`, values encrypted at rest (SMTP password, CAPTCHA secret keys, email and SMS provider credentials, webhook secrets) are exported decrypted. The importing server encrypts them with its own key, so the two servers' `WEBHOOK_SECRET_KEY` need not match. Without secrets, the import disables identity providers, LDAP federations, SSO connections and webhooks that need one, and lists `warnings`. `POST /admin/realms/import` validates a version 2 file completely before writing: types, enums, unknown keys, unresolved references, duplicate names, client authentication rules, certificates, and the auth-flow validator on every flow. It answers `400` with `errors: [{path, message}]`. Version 1 files (`1`, `"1"`, `"1.0"`) import with the same mapping as before, now in one transaction; other versions are `400`. An import now also invalidates the replaced realm's cache and the CORS origin cache. **Before you upgrade:** scripts that read export files must handle `version: 2`; scope assignments moved from the top-level `clientScopeAssignments` into each client's `defaultScopes` and `optionalScopes`. Run `…/auth-flows/{id}/validate` on older flows before exporting, because a version 2 import refuses invalid flows. Realm names must be lowercase slugs.

### Removed

- **MySQL and SQLite are no longer listed as supported. Idenplane runs on PostgreSQL 16 or later only.** The server already worked only on PostgreSQL: it uses the PostgreSQL driver, PostgreSQL triggers, row locks and LISTEN/NOTIFY, and the MySQL and SQLite schema variants had fallen behind, so they could not run. Removed: `prisma/schema.mysql.prisma`, `prisma/schema.sqlite.prisma`, `scripts/use-mysql.sh`, `scripts/use-sqlite.sh`, the unused `src/database` provider layer and the `mysql2` dependency. The docs, README, `.env.example` and the dev compose file now say PostgreSQL only. The CLI's rollback restore now also accepts `postgres://` URLs.
- **`NhiCertificateGuard`, `MtlsGuard` and `CertificateValidator`.** They protected no route; devices authenticate at the token endpoint with their certificates instead (see above).
- **`FlowExecutorService`.** The unused executor (any step could be submitted, unsupported steps passed automatically, passkey results were taken from the caller, errors led to fallbacks and the TOTP rate limit was skipped) is replaced by the flow runtime. `AuthFlowService.executeStep` and `getNextStep`, used only by it, are gone too. The auth-flow admin API is unchanged.

### Fixed

- **Invitations created in the admin console can be used.** The console threw away the one-time token the create call returns, so the invitation could never be accepted. The console now shows the token once, with a copy button, its expiry, and the endpoint your application calls to accept it. The button reads _Create invitation_, because Idenplane does not email invitations.
- **A custom theme that sets only some colours no longer breaks its pages.** A theme without every colour in `theme.json` made every hosted page answer `500`. Colours missing from a theme now come from its parent chain, then the defaults.
- **The `master` realm can no longer be deleted, disabled or replaced by an import.** Every administrator signs in through it, so deleting, disabling or overwriting it locked them all out of the console and the admin API. All three now return `400`.
- **Federated sign-ins no longer claim a password.** The token endpoint turned an empty `amr` into `["pwd"]`, so a sign-in through an identity provider was reported as a password sign-in. Such tokens now carry no `amr` claim, because the provider's methods are not known. `acr` is unchanged.
- **SAML responses name the ACS URL they are posted to.** `Recipient` and `Destination` always named the service provider's default ACS URL, even when the request used another of its allowed URLs, so a strict service provider rejected the response.
- **The magic-link email no longer states a fixed lifetime.** The default theme had two contradictory sets of magic-link texts ("15 minutes" and "5 minutes"), and the lifetime is configurable anyway.
- **The admin console offers only NHI credential types that authenticate.** It offered `JWT Bearer`, which the server refuses, and could not display the server's `JWT`, `OAUTH` and `MTLS` types.
- **An expired password no longer loses the sign-in.** After a sign-in was sent to change an expired password, the user landed on a bare login page and the application never got a code. The OAuth request (and "remember me") now waits server-side, keyed by the change token, never in the URL, and the sign-in continues after the change: the second factor or its enrolment, consent, then the code, at the level the password proved. Where the login is bound to a custom flow it starts again through `/auth` with the same request. A risk step-up still comes after the password-expiry and email-verification checks; tests now cover both.
- **A SAML sign-in that had to sign in first is answered.** An SP-initiated request without an SSO session went to the login page and was never answered: every sign-in without an OAuth client ended on the account page. Every sign-in (password, second factor, MFA enrolment, passkey, a custom flow) now continues to `/realms/{realm}/protocol/saml/resume`, which checks the service provider and its ACS URL again and answers the request once.
- **A `null` boolean in the client admin API is `400`, not `500`.** `enabled`, `requireConsent`, `backchannelLogoutSessionRequired`, `publicClient` and `tlsClientCertificateBoundAccessTokens` sent as `null` on create, `PUT` or `PATCH` reached the database and failed with `500`. Nullable fields such as `tokenEndpointAuthMethod`, `requiredAcr` and the `tlsClientAuth*` rules still accept `null`.
- **`POST …/mfa/sms` authenticates the client like the token endpoint.** It ignored HTTP Basic and the client certificate, so a client using Basic or `tls_client_auth`/`self_signed_tls_client_auth` could not request an SMS code. The certificate listener now also serves this endpoint.
- **Creating a user accepts `emailVerified`.** `POST /admin/realms/{realm}/users` refused the field with `400`, so a verified user took a second request. It is optional and defaults to `false`.
- **The `profile` scope now includes `updated_at`.** It was listed in the scope's claims but never sent. ID tokens and userinfo now carry it, in seconds since the epoch (OIDC Core §5.1), and discovery lists it in `claims_supported`.
- **Theme changes are recorded as admin events** (resource type `THEME`). Creating, updating, publishing, restoring and deleting a theme left no trace in the admin events.
- **The API reference reports the real server version**, not `0.1.0`. The docs now explain that each server serves its full reference at `/api` (Swagger UI) and `/api-json`, replacing a link to a page that did not exist.
- **`auth_time` no longer moves to the moment of consent.** After a fresh sign-in followed by the consent screen, the ID token's `auth_time` was the time the user clicked Allow. It is now the time they signed in, so `max_age` checks are exact.
- **Passkeys without a signature counter can sign in.** Most synced passkeys always report a counter of 0, which was rejected as a rollback; a counter of 0 is now accepted while it stays 0 (WebAuthn §6.1.1).
- **Passkey sign-in follows the password sign-in.** It validates the authorization request before creating a session, records a `LOGIN` event, honours `prompt=consent` and the client's required level through the same decision code, keeps all OAuth parameters, and checks email verification before counting the use of the passkey.
- **"Remember me" survives the second factor.** It was dropped when the user had TOTP or SMS enrolled.
- **A wrong MFA code no longer reads "Too many failed attempts"** when brute-force protection is off (the default). Successful MFA is now recorded as an `MFA_VERIFY` event, and a rate-limited SMS attempt stays on the SMS form.
- **A client that requires a passkey refuses a risky password sign-in directly** instead of first sending the user through TOTP.

## [0.7.0] - 2026-11-12

A security and correctness release. It closes vulnerabilities in LDAP federation, database TLS during migrations, the default admin password, device certificates, verification links, token claims, flow assignment and passkey sign-in; makes a fresh sign-in enforce a client's required authentication level; fixes every OpenID Connect failure the OpenID Foundation conformance suite's basic plan reported against 0.6.0; makes the Helm chart start with its defaults on official PostgreSQL and Redis images; gives Docker Compose a setup helper with unique secrets; and adds a production checklist. Read _Before you upgrade_: several defaults changed on purpose.

**Before you upgrade:**

- **First production start needs `ADMIN_PASSWORD`.** With `NODE_ENV=production` (the Docker image default), creating the initial admin now fails when `ADMIN_PASSWORD` is missing, `admin`, a documented placeholder, or shorter than 12 characters. Existing databases already have their admin and are not affected.
- **Root `docker-compose.yml` no longer has a built-in database password.** It reads `POSTGRES_PASSWORD` from `.env`. For an existing volume created with the old file, add `POSTGRES_PASSWORD=idenplane` to `.env` (changing the value does not rotate the password inside an existing volume). Ports 3000 and 5432 now listen on localhost only.
- **Helm:** the chart now creates a `<release>-idenplane-keys` Secret with `ADMIN_API_KEY`, `ADMIN_PASSWORD`, `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT`. Values you set under `secrets:` win; empty ones are generated on first install and kept on upgrades. Rendering fails on the old placeholders (`change-me-in-production`, `REPLACE_WITH_STRONG_SECRET`, the production values' database password), so pass real values or leave the keys empty.
- **Helm with Argo CD, Flux or `helm template`:** these cannot read a stored Secret back, so generated keys would change on every render. Create the four keys yourself and set `secrets.existingSecret`.
- **Helm chart 0.3.0 drops the Bitnami PostgreSQL and Redis sub-charts.** Their `docker.io/bitnami` images are no longer published, so the bundled database could not start. The chart now runs the official `postgres` (17, Debian) and `redis` images and reuses the existing PostgreSQL volume and password. Before upgrading, take a `pg_dump`, then delete the old StatefulSets with `--cascade=orphan` (see _Upgrading from chart 0.2.x_ in the Kubernetes guide). The bundled database and Redis passwords are now generated when empty.
- **Migrations:** two run on start. They add `auth_time` and `session_id` to authorization codes and `auth_time` to sessions; all are nullable.
- **A client's `requiredAcr` now applies to a fresh sign-in too**, not only to SSO. A client that requires MFA sends a password-only user through TOTP enrolment (or their existing second factor) before it gets a code; a client that requires a passkey gets `access_denied` for a password sign-in. Check clients that set `requiredAcr`.
- **The SSO cookie is `SameSite=Lax`** (was `Strict`), so applications on other sites see the session on the authorization and logout redirects. Custom themes should add `<input type="hidden" name="prompt" value="{{prompt}}">` to `login.hbs` and `register.hbs` for `prompt=consent` to survive the form; without it nothing breaks, consent just isn't forced.

### Added

- **Production checklist** in the deployment docs: public HTTPS, secrets, a verified TLS connection to the database, and off-host backups with a restore check.
- **Next.js example: server-side sessions and a protected API.** The quickstart can keep tokens on the server in PostgreSQL behind an HTTP-only cookie, with refresh, sign-out, encrypted backup/restore and scheduled cleanup; `/api/profile` verifies the access token on the server and only returns the caller's own profile. A new CI workflow runs these flows against an image built from the commit, over HTTP and HTTPS.
- **`scripts/setup-env.cjs`** writes a `.env` with unique random database, admin, API and webhook secrets for Docker Compose or a source checkout. It refuses to overwrite an existing `.env`, so keys that encrypt stored data are never replaced. The README and Quickstart use it.

### Security

- **Database migrations verify the server certificate.** With `DATABASE_URL=…?sslmode=verify-full&sslrootcert=<ca>`, the server verified the database certificate, but Prisma's migration engine, which reads different parameter names, encrypted without verifying it. The Docker image now translates the parameters for `prisma migrate deploy`; `DATABASE_MIGRATION_URL` overrides the URL used for migrations.
- **A fresh sign-in ignored the client's required authentication level.** Only the SSO path enforced `requiredAcr`, so a client requiring MFA got a password-only code from the login form. See _Before you upgrade_.
- **A risky sign-in skipped email verification and password expiry.** The risk step-up redirected to the second factor before those checks; they now run first.
- **Passkey sign-in challenges were shared per realm.** Every usernameless sign-in, and anyone calling the options endpoint, replaced the same stored challenge, so concurrent sign-ins failed and could be disrupted on purpose. Each browser now gets its own challenge, bound by an `HttpOnly` cookie, and verification uses only that one. Passkey sign-in also enforces email verification.
- **NHI credentials no longer return stored private keys.** Listing, reading or creating a credential returned a `privateKeyPem` that had been supplied for it. It is never returned now, and a newly supplied key is encrypted at rest.
- **Assigning an auth flow to a client was not scoped to the realm.** `PUT /admin/realms/{realm}/auth-flows/{id}/assign-client/{clientId}` changed a client of any realm and accepted a flow of any realm. Both must now belong to the realm in the path.
- **Protocol mappers and token-enrichment plugins can no longer change protected token claims.** A mapper or plugin producing `sub`, `aud`, `azp`, `iss`, `scope`, `acr`, `amr`, `sid`, `cnf` or `nbf` could rewrite who or what an access token speaks for; those claims keep the server's values now. In ID tokens, user attributes can no longer replace registered claims.
- **`client_credentials` tokens of clients without a service account carried any requested scope.** The scope is validated like every other grant's.
- **The first production admin can no longer be `admin`/`admin`.** See _Before you upgrade_.
- The Docker build context excludes `.env*`, `.npmrc`, nested `node_modules` and other local files at every level.
- **LDAP federation now verifies the directory server's certificate.** `ldaps://` connections reject an untrusted or mismatched server certificate, and `startTls` on an `ldap://` URL performs a real StartTLS upgrade, with the same checks, before any bind. Every connection is closed after use, and an empty password is refused instead of being sent as an anonymous bind. A directory signed by a private CA needs that CA trusted by the server (for example with `NODE_EXTRA_CA_CERTS`).
- **The mTLS guard no longer trusts certificate headers.** It reads the peer certificate from a verified TLS connection only; `X-Client-Certificate` and `X-Client-Certificate-Fingerprint` request headers are ignored. The unfinished NHI certificate-authentication route now refuses every request until certificates are bound to a tenant-scoped credential.
- **Verification links are bound to their realm.** Password-reset, password-change and email-verification tokens are only accepted on the realm of the user they were issued to. A token presented on another realm is rejected and stays unused.
- **Removed the `hbs` package.** Login pages render through a small built-in view engine on the existing `handlebars` package, with fixed runtime options, a bounded template cache, and template and layout paths confined to the themes directory. Request data can no longer select engine options or the layout. Themes and translation helpers work as before.

### Changed

- **Login, OAuth, step-up and WebAuthn no longer depend on each other in a cycle.** Their services now live in core modules (`LoginCore`, `OAuthCore`, `StepUpCore`, `WebAuthnCore`) and shared types and constants in `src/authn-core`, which also removes every `forwardRef` between them. CI now fails on new import cycles in these modules (`npm run lint:cycles`). As a side effect, `LoginService`, `StepUpService`, `CryptoService` and `PrismaService` each have one instance again: the brute-force module had created second copies, so the step-up cleanup ran twice per interval and brute-force records used a second database pool.
- **The admin console loads each page on demand.** Every page is its own code chunk, so the first load no longer downloads the whole console: the main bundle went from 877 kB to 138 kB (158 kB to 44 kB gzipped). The shell stays on screen with a short loading state while a page loads.

### Fixed

- **Single sign-on and sign-out across sites.** The `Strict` SSO cookie was not sent on redirects from applications on other sites, so they always saw the login page and RP-initiated logout did not end the session.
- **`prompt=consent` is honoured on a fresh sign-in**, not only with an existing session.
- **The token endpoint accepts `client_secret_basic`.** Discovery advertised it, but `/token` ignored the `Authorization: Basic` header, so clients that use it by default (most OIDC libraries and the OpenID conformance suite) got `invalid_client`. Sending Basic together with `client_secret`, or with a different `client_id`, is rejected as `invalid_request`. Discovery no longer advertises `private_key_jwt`, which is not implemented.
- **Introspection reported `client_credentials` tokens of clients without a service account as inactive.** They are active while the client exists and is enabled.
- **JavaScript SDK: sign-out ends the single sign-on session.** `logout()` revokes the refresh token and then sends the browser to the provider's end-session endpoint with `id_token_hint` (and `post_logout_redirect_uri` when configured), so the next sign-in asks for credentials again. The PKCE verifier and state are kept in a separate, client-scoped login transaction that expires after 10 minutes and survives the full-page redirect even when tokens use in-memory storage.
- **NHI device certificates are real X.509.** Generated certificates are standard X.509 signed with the requested key, with the requested validity, subject and SANs, and they parse with standard X.509 tooling such as Node's `X509Certificate`. Validation reads the real validity dates and rejects malformed or expired certificates.
- **`prompt=none` works with a valid session.** Silent authorization used to return `login_required` even when the user was signed in. It now completes without UI when the session, redirect URI, consent and requested assurance allow it, and returns `login_required`, `consent_required` or `interaction_required` otherwise.
- The integration-test database preflight no longer shells out to `prisma db execute`, so it works the same on Windows and Linux.
- **OpenID Connect conformance fixes**, found by running the OpenID Foundation conformance suite (oidcc-basic, static client) against Idenplane:
  - The UserInfo endpoint accepts POST, with the access token in the `Authorization` header or as a form `access_token` parameter (OIDC Core §5.3.1, RFC 6750). Sending it in both places is rejected.
  - The authorization endpoint accepts a form POST (OIDC Core §3.1.2.1).
  - `request` and `request_uri` are rejected with `request_not_supported` / `request_uri_not_supported` instead of being ignored, and discovery states `request_parameter_supported` and `request_uri_parameter_supported` as `false`.
  - `auth_time` is when the user signed in, not when the code was exchanged, including for codes issued from an SSO session. `max_age` is honoured: an older sign-in is repeated, or `prompt=none` returns `login_required`.
  - `offline_access`, advertised in discovery, is granted, with the realm's offline token lifespan, when a code-returning grant (authorization code, device) is used by a client that has the `offline_access` client scope assigned. Other grants never get it (OIDC Core §11).
  - When its own client presents a used authorization code again (authenticated, or with the PKCE verifier) within five minutes of the code's expiry, the session the code created ends, so its refresh token stops working and its access token introspects as inactive (RFC 6749 §4.1.2).
  - Discovery no longer lists `backchannel_logout_uri`, a client registration parameter rather than provider metadata; `backchannel_logout_supported` already advertises the feature.
- **The Helm chart did not start with its default values.** The default `ADMIN_API_KEY` was a placeholder the server refuses in production, and the chart never set `WEBHOOK_SECRET_KEY` or `WEBHOOK_ENCRYPTION_SALT`, which production requires. CI now installs the chart on a kind cluster, signs in with the generated password, upgrades it and runs `helm test`.
- **ID tokens issued by a refresh keep the original `auth_time`** instead of the refresh time (OIDC Core §12.2). This was the last failure of the OpenID conformance basic plan.
- Assigning a client scope that is already assigned answers 409 instead of 500.

## [0.6.0] - 2026-11-10

Idenplane gets much faster and runs correctly as several instances. Protocol requests no longer go to the database each time, and `WEB_CONCURRENCY` lets one container use every CPU. Scheduled jobs, webhooks, plugins and first boot now behave when more than one instance runs, and several security fixes land. With one worker per CPU, Idenplane served discovery, JWKS, client-credentials tokens and introspection faster than Keycloak 26.8 on the same machine. See the [benchmarks](docs/docs/benchmarks.md).

**Before you upgrade:**

- **Migrations:** five run on start. They add triggers and indexes, and remove duplicate used-TOTP rows before adding a unique index.
- **Connection pooler in transaction mode:** if Idenplane reaches PostgreSQL through PgBouncer with `pool_mode = transaction`, or a similar pooler, set `CACHE_L1=off` and `LEADER_ELECTION=off`. Notifications and the leader lock need a session. Session mode, or a direct connection, needs nothing.
- **Access log:** only failed requests are logged now. Set `LOG_ACCESS=all` to log every request as before.
- **Helm:** the chart used to default to an image tag that does not exist. See Fixed below.

### Added

- **Published benchmarks** against Keycloak, Zitadel and Authentik, measured on one machine with pinned images, CPUs and memory. The method, the results and the raw data are on the new Benchmarks docs page and in `benchmarks/published/`. The README and introduction now quote measured memory figures instead of estimates.
- **`WEB_CONCURRENCY` runs one worker per CPU** (`auto`, or a number), so one container can use the whole machine instead of about one core. A small primary process forks the workers, restarts one that crashes, stops the container if workers keep failing at startup, and stops them gracefully on SIGTERM; `/admin/metrics` reports the whole container. The default stays one process. The CPU count honours the container's cpuset and CPU quota (a Kubernetes CPU limit), and the Argon2, database-pool and throttle budgets are split between workers rather than multiplied.
- The server now shuts down gracefully on SIGTERM/SIGINT (it used to stop at once): in-flight requests finish, and the leader lock and database connections are released.

### Security

- **A risk-triggered step-up stepped up every user of the client.** Continuous verification enforced a risky session's step-up by raising the `requiredAcr` of its whole client, permanently. It now applies to that user only: the authorization endpoint requires the risk's ACR (MFA, or WebAuthn at critical risk) of a user with a flagged session, until the flag expires. The trigger also recorded the required ACR as already _satisfied_ for the session, and it announced the same step-up (risk event and WebSocket push) every minute until it expired; each risk episode is now announced once.
- **Registration, email verification and magic links had no rate limit at all.** They were exempt from the global throttle and had no realm limit, so anyone could create accounts or have any address flooded with verification or sign-in mail. They now fall under the global throttle and the realm's IP limit. A verification resend or a password reset sends at most one email a minute per account, with the same response either way.
- **Concurrent failed sign-ins went uncounted.** The brute-force counter runs Serializable, and PostgreSQL aborts one of two conflicting transactions; that failure was rolled back and never counted, so a parallel password-guessing burst got many more tries than `maxLoginFailures`. Aborted transactions are now retried, and the lockout email is sent once, after the lockout has committed.
- **One refresh token could be redeemed several times at once.** Concurrent refreshes with the same token each checked it was live, then each revoked it and got new tokens: several token families from one. The revocation is now the claim, conditional on the token still being live; a request that loses is treated as reuse, and the session's refresh tokens are revoked (RFC 9700).
- **A refresh could widen the scope.** A `scope` broader than the token was granted was issued as asked. It is now refused with `invalid_scope` (RFC 6749 §6); a narrower scope still works.
- **A disabled user could keep refreshing tokens.** The refresh grant now refuses them.
- **A TOTP code could be accepted more than once.** Submissions of the same code checked that it was unused before any of them recorded it, so concurrent ones (on one instance or several) all passed. The code is now claimed by inserting it under a new unique index on (user, code), and only the first insert wins; an earlier use whose window has passed is taken over, so a code that comes round again still works.

### Changed

- **Only failed requests get an access-log line by default** (`LOG_ACCESS=errors`): 4xx at `warn`, 5xx at `error`. A line for every request cost throughput on the busiest endpoints. `LOG_ACCESS=all` logs every request as before, and `off` none; application logs are unaffected.
- **Client-credentials tokens, introspection and userinfo no longer query the database per request.** What a token says about its user (profile, roles direct and through groups, custom-attribute claims), the realm's scope mappers, the revoked token ids and whether a session still exists are cached in every process. New triggers announce every change to them, as for realms and clients, so a disabled user, a changed role, a revoked token or an ended session is seen by the next request.
- Each signing key is parsed once instead of on every token signed or verified.
- The protocol endpoints (token, introspection, discovery, JWKS, userinfo) are matched before the admin routes.
- The global throttler counts hits per second, so a request costs the same however many the client has made. (The library's storage filtered every hit in the window on each request.)
- Checking for pending migrations (at startup, on the admin version endpoint and in the upgrade checks) no longer blocks the server while the Prisma CLI runs.
- The Docker image no longer ships npm's and Prisma's download caches, source maps, TypeScript, or Prisma's query compilers for other databases.

- **Realms, clients, signing keys and CORS origins are cached in every process**, with no Redis needed. Discovery, JWKS and every realm-scoped request no longer query the database each time. The database itself keeps the copies current: triggers on `realms`, `clients` and `realm_signing_keys` announce each change with PostgreSQL `NOTIFY`, and every process and replica drops what changed as soon as it hears it, however the change was made. While that connection is down a process reads from the database, and it starts empty once reconnected. Set `CACHE_L1=off` behind a connection pooler in transaction mode. With Redis, the same announcements delete the shared entries.
- The realm rate-limit settings are read from the realm cache instead of one query per check.
- In-process cache hits no longer copy the cached object: a value is copied once on its way in and deeply frozen, then shared by every reader. Copying it on every read was the largest single cost left on cached requests.
- **Token, introspection, revocation and token-verification requests no longer read the client and the realm's signing key from the database each time.** Both are cached in-process only (never in Redis: they hold the client's secret hash and the private key) and dropped as soon as the database announces a change, so a disabled client or a new signing key takes effect on the next request. All 17 places that looked up the active signing key now share one lookup, which also picks the newest active key everywhere (some picked any active key).
- **The Docker image is about 620 MB smaller on disk** (447 MB to 317 MB to download). A final `chown -R /app` copied all of `node_modules` into a second layer only to change its owner. The app code and `node_modules` now stay owned by root, so a compromised process cannot rewrite them; the `node` user owns only what the server writes: `/app` itself, `uploads`, `backups` and `themes`.

### Fixed

- **The Helm chart could not start Idenplane with its defaults.** The image tag defaults to the chart's `appVersion`. That was `0.0.1`, which was never published, so a default install could not pull its image. `appVersion` is now `0.6.0` (chart `0.2.0`). The release check now refuses a tag that does not match `appVersion`, so the two can no longer drift apart.
- **The database rate limiter (without Redis) could let a client past its limit at every window boundary.** Concurrent requests could each restart an expired window and wipe the others' counts. Counting and restarting a window is now one atomic statement.
- **Theme asset upload never worked.** `POST /admin/realms/{realm}/themes/assets/upload` rejected every file (`property data should not exist`): the nested DTO was never transformed, so validation stripped its fields. Had it accepted one, the returned URL (`/themes/assets/...`) was served by nothing. Uploads are now accepted and served from `/themes/uploads/{realmId}/{file}`, with a sandboxing Content-Security-Policy and `nosniff` so an uploaded SVG cannot run script, and long-lived caching; a name's own extension is no longer doubled (`logo.png.png`).
- **Disabling or uninstalling a plugin took effect only on the instance that handled the request.** The others kept running it, token enrichment and event listeners included, until they restarted. Every instance now follows the change at once (PostgreSQL `NOTIFY`), runs its own `onEnable`/`onDisable`, and rereads all plugin states after any gap in that channel; `onUninstall` still runs once.
- **Instances booting together on an empty database crashed, and could leave the master realm without an admin for good.** First-boot seeding is now one transaction behind a PostgreSQL advisory lock: one instance seeds, the others find it done. A seed interrupted halfway can no longer leave a realm that every later boot takes for complete. The setup wizard's state and a plugin's first install are likewise created once when requests or instances race; an instance that loses the plugin race used to run without the plugin.
- **NHI credential policies with `autoRotate: true` did nothing:** their scheduler was never registered. It now runs, on the elected instance. When a credential reaches its rotation threshold it is flagged `rotationRequired` and an `nhi.credential.rotation_due` webhook is sent, once; the owner rotates it through the API, which returns the new key. The unregistered code would have revoked the working key and stored a replacement nobody could learn.
- **Scheduled jobs ran once per instance, and two of them twice per instance.** Risk re-evaluation, step-up and termination checks, trust decay and NHI credential rotation now run on one elected instance (a PostgreSQL advisory lock; another instance takes over within about 15 s). That ends duplicate termination emails and audit rows, N-fold trust decay, and duplicate credential rotations. The step-up and termination checks also carried a second `@Interval` of their own, which is removed. Live session events reach a client on whichever instance holds its WebSocket. `LEADER_ELECTION=off` restores the old behaviour.
- **Webhooks were delivered once per instance.** Every instance (Helm runs 3 by default) drained the same outbox batch and sent each event. An event is now claimed with a conditional update on the state it was read in, so only one instance delivers it. An event left PROCESSING by an instance that died mid-delivery is now taken over after a 5-minute lease; it used to stay stuck forever.
- **Concurrent sign-ins for the same user could fail with a 500.** Once the user was at the realm's session cap (`maxSessionsPerUser`, 10 by default), a sign-in could evict another sign-in's session in the moment between its creation and its refresh token's, which then failed on a foreign key. A new session and its refresh token are now one write, and the cap is applied afterwards, to older sessions only, so concurrent sign-ins all succeed and the newest sessions are kept. A refresh or code exchange whose session has meanwhile ended answers `invalid_grant` instead of a 500. Evicting older sessions at the cap is one statement and can no longer fail a sign-in: concurrent evictions could deadlock, and the loser's sign-in got a 500.
- The default Argon2 concurrency and database pool size now follow the CPUs the process may use (its cpuset), not every core of the host, which oversized both in pinned containers.
- **CORS denied every client origin from five minutes after boot.** The allowed-origin set expired and nothing reloaded it; the same happened right after any client edit. It is now reloaded on every client change and never expires to empty.
- **Changes that bypassed cache invalidation were served stale with Redis.** These were:
  - assigning a login flow to a client;
  - a risk-triggered raise of a client's required ACR;
  - overwriting a realm on import;
  - a client looked up by its database id.

  They are now invalidated by the database, along with every other write.

- With several instances, a CORS change reached only the instance that made it until the others' 5-minute cache expired. It now reaches all of them at once.

## [0.5.2] - 2026-11-08

Machine-to-machine authentication gets much faster and stops dropping tokens under load, and clients created by the setup wizard or imported from Authentik or Zitadel can authenticate at all. **If you rely on a `refresh_token` from client_credentials, read Changed below.** The upgrade runs one migration and needs no secret rotation.

### Fixed

- **Clients created by the setup wizard, or imported from Authentik or Zitadel, could not authenticate.** Their secrets were stored as plaintext, which the secret check could not read (500 on every token request) ([#1702](https://github.com/idenplane/idenplane/pull/1702)). A migration hashes those rows; the clients work with the secrets they already have. The wizard also no longer keeps a copy of the secret in its own state.
- A client secret left in the database in no known hash format is now rejected with `invalid_client` instead of a 500.
- **A client_credentials token could turn inactive within seconds under load.** Each token for a client with a service account (every confidential client with `client_credentials` gets one) opened a session, and only the newest 100 were kept, so a client that requested tokens quickly saw its earlier, unexpired tokens fail introspection. These tokens no longer have a session, so nothing pushes them out ([#1704](https://github.com/idenplane/idenplane/pull/1704)).
- Userinfo now rejects a token whose user has been disabled. Introspection already did.
- The docs sent the admin key in `X-API-Key` in 56 examples, which the Admin API does not read, so each of them returned 401. They now use `x-admin-api-key`, and the regenerate-secret response examples match what the endpoint returns ([#1705](https://github.com/idenplane/idenplane/pull/1705)).

### Changed

- **client_credentials no longer returns a `refresh_token`, `id_token` or `session_state` for a client with a service account**, as RFC 6749 §4.4.3 asks and as clients without a service account already behaved. The access token keeps the service account's claims and roles but no `sid`. Ask for a new token when one expires. Each token request also writes nothing to the database any more, where it used to create a session and a refresh token and prune old sessions. Disabling the service account, or revoking a token, still ends it. In the benchmark harness on 2 CPUs this grant went from 41 to 143 requests per second, with p95 from 3.1 s to 0.33 s.
- **Client secrets and service-account API keys are checked in microseconds instead of one Argon2 run per request.** Every token, introspection, revocation and API-key request used to pay 64 MiB and three passes of Argon2id, which capped throughput and queued behind user logins. Secrets Idenplane generates (256 random bits) are now stored as SHA-256 and compared in constant time; a slow hash protects nothing against a 2^256 search. Secrets that came from another system and may have been chosen by a person stay on Argon2id. Existing secrets move to the new format the first time they are used, with no rotation needed ([#1702](https://github.com/idenplane/idenplane/pull/1702)).
- Realm import keeps a client secret hash from an export made with secrets, and hashes a plaintext secret written into the file by hand.
- The benchmark harness runs on Docker Desktop and with locally built images ([#1703](https://github.com/idenplane/idenplane/pull/1703)).

## [0.5.1] - 2026-11-07

Forward auth did not work in 0.5.0. This release fixes it and checks it against real Traefik, nginx and Caddy. **If you use forward auth, upgrade, and update your nginx config** (below).

### Fixed

- **Forward auth could not sign anyone in** ([#1699](https://github.com/idenplane/idenplane/pull/1699)). Three server bugs, each enough on its own:
  - `verify` redirected to a relative URL. Traefik resolved it against Idenplane's internal address, so browsers were sent to a host they cannot reach. The redirect is now absolute, built from `BASE_URL`.
  - `start` sent the browser to an authorize path that does not exist (404). It now uses `/protocol/openid-connect/auth`.
  - `callback` sent the client's stored secret hash as its secret, so every confidential client failed with `invalid_client`. Idenplane now redeems the code itself, with PKCE in place of the secret.
- **Forward auth with nginx returned 500 on every page.** `auth_request` cannot pass a redirect on. Requests from nginx now get a 401 and the sign-in URL in `X-Idenplane-Login`, and the guide's nginx config redirects to it. **Update your nginx config to the one in the guide.** The old one also redirected to the internal `idenplane:3000` address.
- The forward-auth example (`examples/forward-auth-traefik`) failed at setup: its seed sent fields the admin API rejects, and Traefik 3.3 cannot talk to Docker Engine 29.

### Security

- A forward-auth sign-in is now bound to the browser that started it. A callback link opened in another browser fails instead of signing that browser in, including a link an attacker made for their own account (login CSRF).

### Changed

- Benchmarks: removed comparison numbers that no benchmark ever produced ([#1696](https://github.com/idenplane/idenplane/pull/1696)), and added a reproducible Idenplane vs Keycloak harness ([#1698](https://github.com/idenplane/idenplane/pull/1698)).
- CI runs the forward-auth example end to end on every PR, and pins the PostgreSQL 16 client for the backup tests ([#1697](https://github.com/idenplane/idenplane/pull/1697)).

## [0.5.0] - 2026-11-07

SMS becomes a real second factor, "Require MFA" is enforced on every way in, the server moves to NestJS 12 and Node 24, and Idenplane can sit in front of other apps as a forward-auth proxy.

### Added

- **SMS multi-factor authentication** ([#1690](https://github.com/idenplane/idenplane/pull/1690), [#1691](https://github.com/idenplane/idenplane/pull/1691)):
  - Users add, change and remove a phone on the account page, and sign in with a texted code.
  - Realms that require MFA can let new users enrol a phone instead of an authenticator app.
  - Step-up and the token API accept texted codes: `mfa_methods` on `mfa_required`, `POST …/openid-connect/mfa/sms`, and `mfa_method=sms` on the `mfa_otp` grant.
  - Codes are bound to the sign-in they were sent for, capped at 5 guesses per challenge, single-use, and stored only as keyed hashes. Phone numbers are encrypted.
  - Sending is limited per challenge, user, phone, IP and realm (`SMS_REALM_HOURLY_LIMIT`).
  - The admin console can switch SMS MFA on (a provider is required), list a user's factors, and remove just the phone.
- **Forward-auth proxy mode** for Traefik, nginx and Caddy, managed from the admin console, with a guide and a runnable Traefik example ([#1486](https://github.com/idenplane/idenplane/pull/1486), [#1487](https://github.com/idenplane/idenplane/pull/1487), [#1488](https://github.com/idenplane/idenplane/pull/1488))
- Admin MFA status lists the user's `methods`, and `DELETE …/users/:id/mfa/sms` removes only the phone
- Contributor setup guide and coding standards ([#1511](https://github.com/idenplane/idenplane/pull/1511)), and a release-process page ([#1515](https://github.com/idenplane/idenplane/pull/1515)). The setup guide's steps now run in CI on Linux, macOS and Windows (WSL) ([#1692](https://github.com/idenplane/idenplane/pull/1692))

### Changed

- **Upgraded to NestJS 12** ([#1665](https://github.com/idenplane/idenplane/pull/1665)). CI and the Docker image run on **Node 24** ([#1651](https://github.com/idenplane/idenplane/pull/1651)).
- **Every second-factor check now counts any factor** (authenticator app or SMS). Before, it counted only TOTP.
- `DELETE /admin/realms/:realm/users/:id/mfa` removes **every** second factor and the recovery codes. Use `…/mfa/totp` or `…/mfa/sms` to remove just one.
- **Recovery codes** are kept while the user still has another factor, and enrolling a second factor no longer replaces them.
- Theme pages fall back to English for any message a locale hasn't translated, instead of showing the raw key.
- Java SDK moves to Spring Boot 4 and Spring Security 7, released separately as `java-v1.1.0` ([#1499](https://github.com/idenplane/idenplane/pull/1499), [#1514](https://github.com/idenplane/idenplane/pull/1514)).

### Fixed

- **Security:** a realm's "Require MFA" setting could be bypassed. An unenrolled user could get a single-factor SSO session that `/authorize` and SAML accepted. Sessions now record the level they reached, and enrolment is required before any session is issued ([#1686](https://github.com/idenplane/idenplane/pull/1686)).
- **Security:** federated (social / IdP) sign-ins skipped TOTP, consent and the disabled-user check, and could link to an existing account through an unverified email. They now go through the same login flow as passwords ([#1687](https://github.com/idenplane/idenplane/pull/1687)).
- **Security:** email provider keys were returned by the admin API, and the SMTP password was stored unencrypted. Both are now redacted and encrypted, and are kept when a form is re-saved ([#1688](https://github.com/idenplane/idenplane/pull/1688)).
- **Security:** two parallel submissions of the same correct code could each complete a sign-in. MFA challenge attempts and recovery codes are now claimed atomically.
- **Security:** reserved render options can no longer be smuggled into theme templates ([#1685](https://github.com/idenplane/idenplane/pull/1685)).
- Removed a malicious secret-exfiltration workflow that had been pushed to the repository ([#1650](https://github.com/idenplane/idenplane/pull/1650))
- Realm SMS settings now save, stay encrypted and take effect ([#1684](https://github.com/idenplane/idenplane/pull/1684))
- `webAuthnUserVerificationRequired` is accepted and persisted on realms ([#1682](https://github.com/idenplane/idenplane/pull/1682))
- `npm run db:setup` failed on every fresh checkout, because the seed didn't load `.env` ([#1692](https://github.com/idenplane/idenplane/pull/1692))
- The Docker `latest` and `main-<sha>` tags were never published on pushes to `main` ([#1413](https://github.com/idenplane/idenplane/pull/1413))

### Security

- All open Dependabot and code-scanning alerts resolved. Dependencies updated across the server, admin console, docs, SDKs and examples.

## [0.4.0] - 2026-08-04

Native Java and Android SDKs reach Maven Central, `idenplane-mcp` ships, and the admin console rounds out webhooks, organizations, SCIM, and plugin management.

### Added

- Native Java SDK (`idenplane-java`) — OIDC token validation, Spring Boot auto-configuration starter, Jakarta EE Servlet/JAX-RS filters, a Project Reactor wrapper, and a runnable sample app ([#1326](https://github.com/idenplane/idenplane/issues/1326))
- Android SDK reaches Maven Central — buildable with CI, unit-tested, Jetpack Compose helpers, a Compose quickstart demo app ([#1325](https://github.com/idenplane/idenplane/issues/1325))
- `idenplane-mcp` — first-party stdio MCP server for AI agent integration, including group-management tools
- `idenplane-go` and `idenplane-python` — Role and Group admin services
- Terraform provider — Identity Provider and User Federation resources
- Multi-provider email abstraction (Resend, SendGrid, Mailgun, Postmark, SMTP)
- SMS provider configuration UI with card-grid selector
- Admin UI: webhooks, service accounts, organizations, custom attributes, SCIM, authorization policies, plugins, impersonation, risk-assessment routing, an interactive migration wizard, a locked-out-accounts dashboard panel, a failed-login heatmap, and an expanded client template catalog (8 → 23 apps)
- Zitadel and Authentik migration importers, alongside the existing Keycloak/Auth0 tooling
- Real-time WebSocket push for session termination and step-up-required events
- Security email sent when a user changes their password; email notification when a session is terminated by continuous verification
- Production Docker Compose templates with Traefik+TLS and Nginx+TLS (Redis included)
- Next.js and framework-free vanilla JS quickstart examples; real-browser E2E test suite for the admin console
- Architecture Decision Records and a contributor architecture overview, published under docs/Contributing

### Changed

- Corrected the Java SDK's Maven groupId from `io.idenplane` to `com.idenplane`, matching the domains the project actually owns ([#1326](https://github.com/idenplane/idenplane/issues/1326))
- Split licensing: the server/core stays AGPL-3.0, every SDK/client package is MIT
- Centralized SDK bearer-token extraction, JWT decoding, and role resolution instead of duplicating it per-SDK

### Fixed

- Android SDK: `logout(activity)` now actually clears the browser-side session via a Custom Tab, matching what its doc comment always promised
- Off-by-one in the webhook durable-queue retry backoff
- Realm creation no longer skips its admin audit event

### Security

- Patched all outstanding Dependabot vulnerability alerts across the server, admin-ui, docs, and SDK packages

## [0.3.0] - 2026-05-21

Enterprise provisioning, GraphQL Admin, and the Idenplane rebrand under AGPL-3.0.

### Added

- SCIM 2.0 User Provisioning endpoints for enterprise IdP sync
- GraphQL Admin API alongside the REST surface
- Continuous Verification — step-up and termination services for in-session risk response
- Theme Builder with server-side live preview rendering
- Complete User Self-Registration Portal
- Automated upgrade & migration tooling
- Performance benchmark suite
- Phone-number fields for SMS OTP

### Changed

- Rebranded from AuthMe to Idenplane under AGPL-3.0
- Adopted "The Bracket" logo system ([#897](https://github.com/idenplane/idenplane/pull/897))

### Performance

- admin-ui: Vite proxy, query caching, React.memo

### Security

- Closed all 14 bug-reproduction vulnerabilities; full E2E green
- Closed IDOR in role removal
- Patched all Dependabot vulnerabilities across SDKs, docs, Java, and Go example ([#892](https://github.com/idenplane/idenplane/pull/892))
- Removed unused vulnerable xmldom direct dependency ([#891](https://github.com/idenplane/idenplane/pull/891))
- Bumped Go example deps to fully-patched versions ([#896](https://github.com/idenplane/idenplane/pull/896))

## [0.2.0] - 2026-03-26

A major expansion month: 5 new SDKs, the Visual Flow Designer, B2B organizations, and AI-powered risk assessment.

### Added

- Native iOS and Android SDKs ([#22](https://github.com/idenplane/idenplane/pull/22))
- Next.js, Vue, and Angular framework SDKs ([#23](https://github.com/idenplane/idenplane/pull/23))
- Visual Authentication Flow Designer (Feature 24)
- Custom Authentication Flow Engine (Feature #20)
- Organization & Team Management — B2B multi-tenancy ([#27](https://github.com/idenplane/idenplane/pull/27))
- Step-Up Authentication (Feature #19)
- Migration tools from Keycloak & Auth0 ([#134](https://github.com/idenplane/idenplane/pull/134))
- AI-powered Risk Assessment & adaptive auth ([#25](https://github.com/idenplane/idenplane/pull/25))
- API versioning & smooth upgrade system (Feature #17)
- Non-Human Identity (NHI) management (Feature #18)
- WebAuthn / FIDO2 passwordless authentication
- ABAC policy engine (Feature #10)
- Plugin & extension system (Feature #26)
- User impersonation for admin troubleshooting ([#271](https://github.com/idenplane/idenplane/pull/271))
- Webhook & event notification system ([#266](https://github.com/idenplane/idenplane/pull/266))
- Audit log export & streaming ([#269](https://github.com/idenplane/idenplane/pull/269))
- Per-client, per-user, per-IP rate limiting ([#265](https://github.com/idenplane/idenplane/pull/265))
- Redis session & cache layer ([#268](https://github.com/idenplane/idenplane/pull/268))
- i18n for Login & Account pages ([#270](https://github.com/idenplane/idenplane/pull/270))
- Multi-database support — SQLite, MySQL, PostgreSQL
- Official Kubernetes Helm chart (Feature #16)
- Custom user attributes & registration flows (Feature #15)
- CLI v1.0.0 with full management capabilities
- SDK v1.0.0 with advanced auth features

### Security

- SAML XML canonicalization & ACS URL validation
- TOTP replay attack & session fixation prevention
- Plugin integrity, MFA cross-realm, SAML digest, Docker defaults, IP spoofing hardening
- Per-realm rate limiting on token endpoint
- Production WEBHOOK_ENCRYPTION_SALT default blocked
- WebAuthn step-up ceremony verification + Docker entrypoint hardening
- 15 critical bugs fixed across all SDK packages
- 577 @ApiResponse decorators added + HTTP status codes corrected

## [0.1.0] - 2026-02-26

The foundation release: core IAM server with OAuth, OIDC, SAML, MFA, and the initial admin console.

### Added

- OAuth 2.0 endpoints — authorization code, refresh token, device flow, introspection
- OpenID Connect issuer + userinfo
- SAML 2.0 identity provider with signed assertions
- TOTP-based multi-factor authentication
- Realm-level `requireEmailVerification` setting
- Public self-registration page + "Register" link on login page
- Admin console — realms, users, clients, client scopes, protocol mappers, role mappings
- JavaScript SDK (`authme-sdk`) with NestJS/Express server-side integration
- AuthMe CLI for server management
- Server-side token revocation on admin logout

### Fixed

- 4 MFA/2FA bugs found during security audit
- Token & introspect endpoints returning 201 instead of 200
- TOTP setup template form action URL
- `removeUserRealmRoles` returning 200 instead of 204
- Login error messages never displayed on failed login

[Unreleased]: https://github.com/idenplane/idenplane/compare/v0.18.0...HEAD
[0.18.0]: https://github.com/idenplane/idenplane/releases/tag/v0.18.0
[0.17.0]: https://github.com/idenplane/idenplane/releases/tag/v0.17.0
[0.16.0]: https://github.com/idenplane/idenplane/releases/tag/v0.16.0
[0.15.0]: https://github.com/idenplane/idenplane/releases/tag/v0.15.0
[0.14.2]: https://github.com/idenplane/idenplane/releases/tag/v0.14.2
[0.14.1]: https://github.com/idenplane/idenplane/releases/tag/v0.14.1
[0.14.0]: https://github.com/idenplane/idenplane/releases/tag/v0.14.0
[0.13.1]: https://github.com/idenplane/idenplane/releases/tag/v0.13.1
[0.13.0]: https://github.com/idenplane/idenplane/releases/tag/v0.13.0
[0.12.0]: https://github.com/idenplane/idenplane/releases/tag/v0.12.0
[0.11.1]: https://github.com/idenplane/idenplane/releases/tag/v0.11.1
[0.11.0]: https://github.com/idenplane/idenplane/releases/tag/v0.11.0
[0.10.1]: https://github.com/idenplane/idenplane/releases/tag/v0.10.1
[0.10.0]: https://github.com/idenplane/idenplane/releases/tag/v0.10.0
[0.9.1]: https://github.com/idenplane/idenplane/releases/tag/v0.9.1
[0.9.0]: https://github.com/idenplane/idenplane/releases/tag/v0.9.0
[0.8.1]: https://github.com/idenplane/idenplane/releases/tag/v0.8.1
[0.8.0]: https://github.com/idenplane/idenplane/releases/tag/v0.8.0
[0.7.0]: https://github.com/idenplane/idenplane/releases/tag/v0.7.0
[0.6.0]: https://github.com/idenplane/idenplane/releases/tag/v0.6.0
[0.5.0]: https://github.com/idenplane/idenplane/releases/tag/v0.5.0
[0.4.0]: https://github.com/idenplane/idenplane/releases/tag/v0.4.0
[0.3.0]: https://github.com/idenplane/idenplane/releases/tag/v0.3.0
[0.2.0]: https://github.com/idenplane/idenplane/releases/tag/v0.2.0
[0.1.0]: https://github.com/idenplane/idenplane/releases/tag/v0.1.0
