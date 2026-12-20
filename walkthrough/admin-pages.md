# IDENP-74 · Admin console walkthrough

[The router](../admin-ui/src/App.tsx) exposes **59 routes** in this inventory on the shipped image. The [spec](admin-pages.spec.ts) now has **109 independent cases** including the two realm-creation checks. Nine rows overlap with test 13. The existing walkthrough specs are unchanged.

Both supplied runs of the original 108 cases against `idenplane/idenplane:1.3.0` with one Chromium worker reported **98 passed and 10 failed**. Eleven distinct titles failed across the two runs. The [first failure review](#live-run-follow-up) covers those runs.

## SCIM token follow-up

**Both SCIM failures came from the server’s token creation handler.** The supplied run of the rebuilt worktree passed 106 of 106 selected Jest tests, 1,081 of 1,081 console tests and 132 of 135 walkthrough cases. The third walkthrough failure was the harness’s missing Docker executable. Those results precede this fix.

| Case | Evidence from `live-admin-run2.txt` | Regression check |
| --- | --- | --- |
| SCIM / New token is shown once | Lines 42–80 show that the one-time value matched the POST response. The first failure was finding Directory import after reload. | Check the name on the POST response as well as the one-time value. Reload and require the named row without the secret. |
| SCIM / Token status | Lines 81–119 show that the list GET succeeded. The Directory sync row with Enabled was missing before the first click. | Find the seeded ID in the console’s list response, verify its name and enabled state, then require the same row and status in the UI. Disable and re-enable it, verifying each PUT and reload. |

Both paths post a valid `{ name }` to `/admin/realms/:name/scim/tokens`. The console sends that field in `admin-ui/src/pages/scim/ScimConfigPage.tsx:101-108`. The service stores `dto.name`, sets `enabled: true`, and returns a list of objects with `id`, `name` and `enabled` in `src/scim/scim-tokens.service.ts:63-75,98-117`. The page maps each object to a `<tr>` with the name and status at lines 425–438. The English status labels are Enabled and Disabled in `admin-ui/src/i18n/locales/en/common.json:25-26`. The action labels are Disable and Enable in `admin-ui/src/i18n/locales/en/scim.json:38-39`.

The controller imported the DTO class with `type` at `src/scim/scim-provisioning.controller.ts:32`. With decorator metadata enabled, TypeScript 6.0.3 emits `Function` for that type-only class import (`lib/typescript.js:92961,103182-103183`). The pre-fix generated OpenAPI document at `docs/docs/api/openapi.yaml:16762,23232` confirms that the POST body was a `Function` with no properties.

The global validation pipe in `src/main.ts:443-450` transforms the body using that runtime type. Class-transformer 0.5.1 constructs the target and skips properties with no setter on its prototype (`cjs/TransformOperationExecutor.js:147,271-278`). For a function, this leaves the read-only name `anonymous`. That explains how creation could issue a secret and still lose both submitted names. This value is inferred from the code. The reporter log itself does not print the response body.

The controller now imports the class as a value. The DTO declares validation for every field the form sends, so the global whitelist accepts them. The Jest regression uses the controller’s actual parameter metadata. No selector, console code, migration or other walkthrough case needed changing. The latest patch had static review and whitespace checks only. The OpenAPI snapshot was updated to match the decorators without running the generator or CI comparison.

### Files changed for the SCIM token fix

| File | Change |
| --- | --- |
| `src/scim/scim-provisioning.controller.ts` | Bind the runtime request class and document the validation error. |
| `src/scim/dto/scim.dto.ts` | Validate and document the name, description, scopes and expiry. |
| `src/scim/scim-tokens.service.ts` | Use the shared request type and convert the optional ISO expiry to a database date. |
| `src/scim/scim-provisioning.controller.spec.ts` | Check the reflected body type, transformed name, optional fields, stored expiry and invalid inputs. |
| `docs/docs/api/openapi.yaml` | Replace the empty Function schema with the token creation request and document HTTP 400. |
| `walkthrough/admin-pages.spec.ts` | Check POST and GET metadata in the two failing cases and use the shared mutation helper for both toggles. |
| `CHANGELOG.md` | Record the SCIM creation fix under Unreleased. |
| `walkthrough/admin-pages.md` | Record the rebuilt run, verdict, supporting evidence and changed files. |

## Page inventory

`R` stands for `/console/realms/:name`. A repeated route means the case opens a tab, panel, dialog or variant of that same page. Clients and users have sections on one route. The realm and group tabs and the three flow-step tabs keep their selection in the browser, so the tests reopen them after each reload.

Each editable case checks the seed, saves through the console, reloads, checks the change, clears the field, saves again and checks another reload. The table names the reset where a control only offers a default, switch or assignment. “Render” describes the evidence required for a read-only or action-only view. The last column credits only [test 13](admin.spec.ts), including its different choice of field on Group Settings.

| Page or section | Route | Change or render assertion | Optional field cleared or reset | Test 13 |
| --- | --- | --- | --- | --- |
| Dashboard | `/console` | Render the new realm’s card | — | No |
| Realms | `/console/realms` | Render the realm row | — | No |
| Realm · General | `R` | Display name → Updated | Display name | Yes |
| Realm · Tokens | `R` | SSO session idle timeout → 900 seconds | Set to 0 | No |
| Realm · Email | `R` | SMTP From → after@example.test | SMTP From | No |
| Realm · SMS | `R` | Twilio sender → +15550002222 | Sender | No |
| Realm · Security | `R` | WebAuthn relying party name → Updated | Relying party name | No |
| Realm · Events | `R` | Record login events | Turn recording off | No |
| Realm · Theme | `R` | Login theme → midnight | Restore idenplane | No |
| Realm · Magic Link | `R` | Email subject → Updated subject | Subject override | No |
| Realm · Locale | `R` | Limit supported languages to English | Empty selection allows all bundled languages | No |
| Realm · Signing keys | `R` | Rotation → 120 days and render the server’s key ID | Set to 0 | No |
| Realm · Client registration | `R` | Redirect hosts → after.example.com | Redirect host list | No |
| Users | `R/users` | Render reader | — | No |
| User · Profile | `R/users/:id` | First name → Updated | First name | Yes |
| User · Password and security | `R/users/:id` | Reset password and sign in with it after reload. Check MFA status and passkeys | Password input empties. Stored password is write-only | No |
| User · Realm roles | `R/users/:id` | Assign report-reader | Remove assignment | No |
| User · Client roles | `R/users/:id` | Assign reporting’s report-reader | Remove assignment | No |
| User · Groups | `R/users/:id` | Join Readers | Leave Readers | No |
| User · Sessions | `R/users/:id` | Render user, OAuth session and empty offline sessions | — | No |
| Clients | `R/clients` | Render reporting | — | No |
| Client · Settings | `R/clients/:id` | Back-channel logout URI → https://example.com/after | Logout URI | Yes |
| Client · Authentication | `R/clients/:id` | Token endpoint auth method → client_secret_post | Clear method override | No |
| Client · Token exchange | `R/clients/:id` | Add audience client | Remove audience | No |
| Client · Default scopes | `R/clients/:id` | Assign reports | Remove assignment | No |
| Client · Optional scopes | `R/clients/:id` | Assign reports | Remove assignment | No |
| Client · Service account and credentials | `R/clients/:id` | Render the generated username, user link and secret regeneration control | — | No |
| Client role · Edit | `R/clients/:id/roles` | Description of `reports#/viewer` → Updated | Description | Yes |
| Client role · Associated roles | `R/clients/:id/roles` | Add reader to supervisor | Remove reader and verify composite is off | No |
| Realm role · Associated roles | `R/roles` | Add reader to supervisor | Remove reader and verify composite is off | No |
| Initial access tokens | `R/initial-access-tokens` | Render active token with 17 of 17 uses | — | No |
| Proxy applications | `R/proxy-applications` | Render Reports | — | No |
| Proxy · Access rules | `R/proxy-applications/:slug` | Allowed roles → editor | Role list | No |
| Proxy · Status | `R/proxy-applications/:slug` | Disable application | Re-enable | No |
| Groups | `R/groups` | Render Engineering | — | No |
| Group · Settings | `R/groups/:groupId` | Description → Updated description | Description | Yes, parent |
| Group · Members | `R/groups/:groupId` | Render the seeded member and verify its user link | Remove member and verify empty list | No |
| Group · Role Mappings | `R/groups/:groupId` | Assign report-reader | Remove assignment | No |
| Group · Client Roles | `R/groups/:groupId` | Assign reporting’s report-reader | Remove assignment | No |
| Realm sessions | `R/sessions` | Render the active OAuth session and its user link | — | No |
| Client scopes | `R/client-scopes` | Render reports | — | No |
| Client scope · Settings | `R/client-scopes/:scopeId` | Description → Updated description | Description | Yes |
| Client scope · Protocol mapper | `R/client-scopes/:scopeId` | Include full name in ID token | Uncheck target | No |
| Consent categories | `R/consent-categories` | Render Reports | — | No |
| Consent category | `R/consent-categories/:categoryId` | Description → Updated description | Description | No |
| Consent statistics | `R/consent-statistics` | Render the new category with zero grants | — | No |
| Login events | `R/events` | Render LOGIN with the signed-in user ID and session-client | — | No |
| Admin events · Representation | `R/admin-events` | Expand user creation and verify username in the event body | — | No |
| User federation | `R/user-federation` | Render directory | — | No |
| Federation · LDAP settings | `R/user-federation/:id` | Search filter → (sn=After) | Search filter | No |
| Federation · Mappers | `R/user-federation/:id` | Render Department sync with departmentNumber | — | No |
| Identity providers | `R/identity-providers` | Render alias partner | — | No |
| Identity provider · OIDC | `R/identity-providers/:alias` | Display name → Updated | Display name | Yes |
| Identity provider · SAML | `R/identity-providers/:alias` | Single logout URL → https://idp.example.com/after | Single logout URL | No |
| Identity provider · Mappers | `R/identity-providers/:alias` | Render Department claim with departmentCode | — | No |
| SAML service providers | `R/saml-providers` | Render Partner | — | No |
| SAML service provider | `R/saml-providers/:id` | Single logout URL → https://sp.example.com/after | Single logout URL | No |
| Authentication flows | `R/auth-flows` | Render Browser sign-in | — | No |
| Authentication flows · Bindings | `R/auth-flows` | Set realm browser flow to the new flow | Remove binding | No |
| Authentication flow · Editor | `R/auth-flows/:flowId` | Description → Updated description | Description | No |
| Flow step · General | `R/auth-flows/:flowId` | TOTP fallback → backup | Fallback step | No |
| Flow step · Condition | `R/auth-flows/:flowId` | Username equality value → editor | Remove condition | No |
| Flow step · Config | `R/auth-flows/:flowId` | TOTP issuer → Updated | Issuer | No |
| Authentication flow · Preview | `R/auth-flows/:flowId` | Render the TOTP node in preview mode | — | No |
| Registration approvals | `R/registration-approvals` | Render the applicant and email | — | No |
| Registration approvals · Existing account | `R/registration-approvals` | Show the applicant and exclude a disabled former user | — | No |
| Registration fields · Edit | `R/registration-fields` | Placeholder → Updated | Placeholder | No |
| Registration settings | `R/registration-settings` | Allowed domains → after.example.com | Domain list | No |
| Continuous risk dashboard | `R/risk-dashboard` | Render one evaluated active session | — | No |
| Risk policies · Edit | `R/risk-policies` | Description → Updated | Description | No |
| Risk policies · Status | `R/risk-policies` | Disable Travel policy | Re-enable | No |
| Session risk profile | `R/risk-sessions/:sessionId` | Render profile, session ID prefix and correct user link | — | No |
| Organizations | `R/organizations` | Render Partner | — | No |
| Organizations · Portal access | `R/organizations` | Enable portal | Turn off portal | No |
| Organizations · Portal settings | `R/organizations` | Reauthentication interval → 30 minutes | Set to 0 | No |
| Organization · Settings | `R/organizations/:slug` | Display name → Updated | Display name | Yes |
| Organization · Member role | `R/organizations/:slug` | Member → admin | Restore member | No |
| Organization · Single sign-on | `R/organizations/:slug` | Auto-assign members | Turn off auto-assignment | No |
| Organization · SSO connection | `R/organizations/:slug` | Enable Partner SSO | Disable connection | No |
| Webhooks | `R/webhooks` | Render the seeded endpoint | — | No |
| Webhook | `R/webhooks/:webhookId` | Description → Updated description | Description | Yes |
| Service accounts | `R/service-accounts` | Render reporting | — | No |
| Service account · Settings | `R/service-accounts/:accountId` | Description → Updated description | Description | No |
| Service account · API key | `R/service-accounts/:accountId` | Requests per minute → 60 | Rate limit | No |
| Custom attributes · Edit | `R/custom-attributes` | Check that text and number limits are absent, then turn on Show on Registration | Turn off Show on Registration | No |
| Custom attributes · Text without options | `R/custom-attributes` | Open editor and render Department | — | No |
| SCIM · Provisioning | `R/scim` | Enable group synchronization | Turn synchronization off | No |
| SCIM · Create token | `R/scim` | Show the issued token once and render its name after reload | No secret or prefix column after reload | No |
| SCIM · Token status | `R/scim` | Disable Directory sync | Re-enable | No |
| SCIM · Attribute mappings | `R/scim` | Render name.givenName → firstName | — | No |
| Authorization policies | `R/authorization-policies` | Render Reporting | — | No |
| Authorization policy | `R/authorization-policies/:policyId` | Description → Updated description | Description | No |
| Non-human identities | `R/nhi` | Render reporting | — | No |
| Non-human identity · Settings | `R/nhi/:id` | Description → Updated description | Description | No |
| Non-human identity · Credentials | `R/nhi/:id` | Render active Report access credential | — | No |
| Non-human identity analytics | `R/nhi-analytics` | Render one identity | — | No |
| Admin accounts · Assigned realms | `/console/admin-accounts` | Assign the test realm to a new master realm-admin | Remove realm assignment | No |
| Admin accounts · MFA | `/console/admin-accounts` | Toggle requirement or verify environment lock | Restore initial requirement | No |
| Admin API keys · Edit | `/console/admin-api-keys` | Scoped key description → Updated | Description | No |
| My second factors | `/console/mfa` | Render enrolled authenticator and recovery codes section | — | No |
| Installed plugins | `/console/plugins` | Render empty inventory or toggle an installed plugin | Restore initial state if present | No |
| System status | `/console/system-status` | Render healthy system banner | — | No |
| Upgrade status | `/console/upgrade` | Load status and history, verify both fresh-install empty states | — | No |
| Upgrade history | `/console/upgrade/history` | Load audit and render empty migration history | — | No |
| Upgrade wizard | `/console/upgrade/new` | Render the server’s installed version | — | No |
| Migration wizard | `R/migration` | Render source selection for this realm | — | No |
| Setup wizard | `/console/setup` | Render the current wizard or completion notice from server state | — | No |

### Router boundaries and test data

The inventory includes ordinary indexes so a route can fail independently of its detail editor. A switch or assignment that persists on click uses that click as the save. The tests wait for the exact method and path, then reload. Assignment cases also read the saved state through the admin API after the reload when an empty picker could mean “still loading”. Create, rotate, revoke, test and delete actions alone do not constitute editable saved fields. The wizard cases read the current state without starting a migration, performing an upgrade or changing bootstrap setup.

- The 15 resource-creation routes are `/console/realms/create`, `R/users/create`, `R/clients/new`, `R/proxy-applications/new`, `R/groups/create`, `R/client-scopes/create`, `R/consent-categories/new`, `R/user-federation/create`, `R/identity-providers/create`, `R/saml-providers/create`, `R/organizations/new`, `R/webhooks/new`, `R/service-accounts/new`, `R/authorization-policies/new` and `R/nhi/new`. They have no existing record to edit and reload.
- `/console/login` and `/console/register/:realm` are public entry points. `/setup` redirects to the setup wizard. Both `*` entries are fallbacks.
- `R/theme-builder` is gated by `VITE_THEME_BUILDER` in `admin-ui/src/App.tsx:552` and `admin-ui/src/features.ts:12`. The shipped build leaves the flag off. Its unfinished editor targets `demo-theme-id` in `admin-ui/src/pages/theme-builder/ThemeBuilderPage.tsx:67`. The suite covers the shipped Theme tab. It makes no claim about a custom build with the experimental route enabled.
- The realm fixture generates a unique name and deletes that realm in teardown, including on assertion failure. Child names are scoped to that realm. A real OAuth sign-in and code exchange create sessions and login events. A public registration creates a pending applicant. Both use the realm and accounts or policy seeded through the admin API. Event tests poll for the write before opening the page.
- Every case gets a fresh browser context with the MFA-enrolled setup session’s HttpOnly cookie. Master accounts and scoped keys have unique names. Cleanup deletes the temporary master user and revokes the scoped key, which has no delete operation. The global policy and installed plugins have no per-realm instances. The tests restore their initial values in teardown. Saving a default MFA requirement can leave an explicit setting with the same value until the disposable database is removed.

## Live-run follow-up

`A` means `/admin/realms/:name`. The table uses the failing titles from the original runs and line references from the revised checkout. Each regression remains enabled.

| Failure | Verdict | Evidence and regression |
| --- | --- | --- |
| A · Realm creation / Events | Product bug fixed | The GET returned 30, 90 and 14 after a POST requesting 17, 37 and 8. `src/realms/realms.service.ts:177-179` now passes through both retention periods and the deletion grace period. The browser checks the saved values and Jest also checks a zero grace period. |
| A · Realm creation / SCIM | Product bug fixed | Both switches came back true after explicit false values. `src/realms/realms.service.ts:274-276` now passes through `scimUserAutocreate` and `scimGroupSyncEnabled` on POST. Jest and the follow-up GET check both false values. |
| A · Custom attributes / Open a text field without options | Product bug fixed | `prisma/schema.prisma:2046` allows null. Calling `join` on null prevented Edit from populating the form. `admin-ui/src/pages/custom-attributes/CustomAttributesPage.tsx:56` treats missing options as an empty list. The seeded text field must open with Department in the display name. |
| A · Custom attributes / Edit text limits | Product bug fixed | The PUT returned 400. Neither `prisma/schema.prisma:2036-2056` nor `src/custom-attributes/dto/create-custom-attribute.dto.ts:25-85` supports `minLength`, `maxLength`, `min` or `max`. The console omits all four controls and payload keys. No migration or DTO changes. The revised case checks both field types, saves Show on Registration on and off, and reopens the editor after each reload. |
| A · Registration approvals / Excludes disabled existing accounts | Product bug fixed for the reported case | Disabling a user deletes their sessions in `src/users/users.service.ts:540-541` and `src/sessions/sessions.service.ts:217-248`. `src/registration/registration.service.ts:436-473` now applies the same recency, session and prior-login filters to the page and total. `GET /realms/:name/registration/pending` must return only the applicant and a total of 1. |
| B · user / Role mappings | Test fix | A mutation could refetch on the outgoing page. Navigation then discarded that response body. `reloadAssignments` in `walkthrough/admin-pages.spec.ts` now reads the realm role mappings via the admin API after reopening and also checks the console. |
| B · user / Client roles | Test fix | Run 1 hit the same race. The helper reads the selected client’s mappings independently of navigation, with UI checks for assignment and removal. |
| B · Group / Members | Test fix | Run 2 hit the same race. The helper now confirms an empty membership list via the admin API alongside the rendered empty state. |
| C · SCIM / Token status | Product bug fixed in the [SCIM follow-up](#scim-token-follow-up) | The original PUT paths agree with `admin-ui/src/api/scim.ts:70-75` and `src/scim/scim-provisioning.controller.ts:124-144`. The rebuilt run isolated the failure to the missing named row before the click. |
| C · Non-human identity / Credentials | Test fix | The default lifecycle is `PROVISIONING` in `src/nhi/nhi.service.ts:171`. `src/nhi/nhi-credential-status.ts:46-55` correctly reports an inactive identity. The fixture now explicitly seeds `ACTIVE` and still requires an Active credential. |
| C · Organization / SSO connection | Test fix | `admin-ui/src/pages/organizations/OrganizationSsoCard.tsx:83-86,159-162` binds the checkbox to fetched data. The PUT persists `enabled` in `src/organizations/organizations.service.ts:740`. A click now waits for that PUT and the refetched checkbox state, then checks it again after reload in both directions. |

The pending-registration comment specified “recently” without a duration. The filter uses **30 days**, checks OAuth, login and proxy sessions, and excludes users with a recorded successful login in the same realm. The user table has no pending-approval flag. A recently disabled account with no remaining sessions and no retained login evidence can still look like a new applicant, for example when login event recording was disabled. The list and total use the same filter before pagination.

### Additional SCIM findings

Two response mismatches surfaced while tracing the token page. `src/scim/scim-tokens.service.ts:89-92` returns the new secret in `token`, while the console read `plainToken`. The console now displays the returned value once. The list response at lines 106–117 has no `tokenPrefix`, so the empty prefix column was removed. The **SCIM / New token is shown once** case checks the value against the POST response without printing it in assertion messages, then checks that the name remains and the secret and prefix column are absent after reload.

## Run locally

Use a disposable checkout without an existing root `.env`, a fresh Compose database, Node.js 24, Docker Compose v2.20+ and free ports 3000, 5432 and 8025. From the repository root run the following in one shell.

```sh
export IDENPLANE_IMAGE=idenplane:walkthrough
export COMPOSE_PROJECT_NAME=idenplane-walkthrough
export WALKTHROUGH_URL=http://localhost:3000
export WALKTHROUGH_MAIL_URL=http://localhost:8025
unset ADMIN_USER ADMIN_PASSWORD ADMIN_API_KEY
docker build -t "$IDENPLANE_IMAGE" .
node scripts/setup-env.cjs
docker compose --env-file .env.example --env-file .env \
  -f docker-compose.yml -f walkthrough/compose.mail.yml up -d --wait --wait-timeout 180
npm ci --prefix walkthrough
(cd walkthrough && npx --no-install playwright install chromium)
npm test --prefix walkthrough
```

The setup script generates `ADMIN_USER=admin`, `ADMIN_PASSWORD` and `ADMIN_API_KEY` in the root `.env`. The walkthrough reads them from there. Keep bootstrap MFA enabled. To run only this spec, substitute `npm test --prefix walkthrough -- --project=install admin-pages.spec.ts` for the last command. Each invocation enrolls the bootstrap admin once and needs fresh volumes.

Remove the disposable stack and its volumes after the run, including after a failure.

```sh
docker compose -f docker-compose.yml -f walkthrough/compose.mail.yml down -v
```

## CI and files

The existing **Fresh-install walkthrough** PR job builds the checkout, starts the real Compose services and runs `npm test` in `walkthrough`. The install project still runs with one worker, independent contexts and no serial dependency between cases. A failing case retains its Playwright trace and screenshot. The job also captures Compose logs and inbox data on failure.

### Files updated in the failure review

| File | Change |
| --- | --- |
| `walkthrough/admin-pages.spec.ts` | Add isolated live cases, revise the failing cases and verify the one-time SCIM token display. |
| `walkthrough/admin-pages.md` | Record the inventory, live failures, verdicts and reproduction instructions. |
| `src/realms/realms.service.ts` | Forward the five missing realm creation settings. |
| `src/realms/realms.service.spec.ts` | Check explicit retention, zero grace and false SCIM values in the create call. |
| `src/registration/registration.service.ts` | Filter the pending list and count by recency, sessions and sign-in history. |
| `src/registration/registration.service.spec.ts` | Check the fixed-clock cutoff, prior sign-in exclusion and identical list and count filters. |
| `admin-ui/src/pages/__tests__/settingsContract.test.tsx` | Check text and number update payloads, null options, and one-time SCIM token display and dismissal in Vitest. |
| `admin-ui/src/api/customAttributes.ts` | Type nullable options and drop unsupported limits. |
| `admin-ui/src/pages/custom-attributes/CustomAttributesPage.tsx` | Handle null options and remove limit inputs, state and payload keys. |
| `admin-ui/src/i18n/locales/en/custom-attributes.json` | Remove the four unused English labels. |
| `admin-ui/src/i18n/locales/ar/custom-attributes.json` | Remove the matching Arabic labels. |
| `admin-ui/src/api/scim.ts` | Match the token creation and list response types. |
| `admin-ui/src/pages/scim/ScimConfigPage.tsx` | Read the one-time token and remove the empty prefix column. |
| `admin-ui/src/i18n/locales/en/scim.json` | Remove the unused English prefix heading. |
| `admin-ui/src/i18n/locales/ar/scim.json` | Remove the unused Arabic prefix heading. |
| `CHANGELOG.md` | Add one Unreleased entry per product fix. |

### Earlier walkthrough setup and CI changes

| File | Change |
| --- | --- |
| `walkthrough/fixtures.ts` | Type the in-memory admin cookie and support PATCH and DELETE in the console mutation helper. |
| `walkthrough/setup.ts` | Capture the enrolled session once for fresh contexts without a saved browser-state file. |
| `walkthrough/playwright.config.ts` | Include the spec in the install project and raise the suite budget from seven to ten minutes. |
| `walkthrough/compose.mail.yml` | Give only the disposable stack 600 admin-key requests per minute and a global throttle limit of 1000 for console reloads. |
| `.github/workflows/ci.yml` | Raise the fresh-install job timeout from 15 to 20 minutes for the expanded suite. |
| `walkthrough/README.md` | Document the checkout image, test scope and focused command. |
