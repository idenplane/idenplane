---
id: admin-console
title: Admin Console
sidebar_position: 3
description: Tour of the Idenplane admin console — signing in, realms, and where each setting lives
---

# Admin Console

The admin console is served by the same process as the API, at **`/console`**. Everything it does goes through the Admin API, so anything here can also be scripted — see the [API Reference](/api).

---

## Signing in

Go to `http://localhost:3000/console`. The login page offers two modes:

**Admin credentials** — the username and password of an admin account. This is the normal way in. The initial account is `ADMIN_USER` (default `admin`) with the password from `ADMIN_PASSWORD`. There is no default password: if `ADMIN_PASSWORD` is unset outside production, the first start generates one and prints it once in its log. See [How the first admin password is chosen](/configuration/environment-variables#how-the-first-admin-password-is-chosen).

**API key** — the value of `ADMIN_API_KEY`. Useful for automation, or for a break-glass login.

**Second factor.** Once you have set up an authenticator app or a passkey (**Two-factor** in the header, or `/console/mfa`), the console asks for it after the password. A new install requires one for every admin: the first sign-in takes you straight to the setup page, and you save your recovery codes there. See [Admin console MFA](/security/admin-mfa).

**Session renewal.** The console renews a valid session during activity after the one-hour token passes its halfway point. Sign in again after 12 hours from the original sign-in, or when an idle session expires. After signing in, the console returns to the page you were using.

:::warning
Change the initial admin password after the first sign-in, especially if it was generated and printed in the log.
:::

### Change your password

Since 1.7.0, you can change your own password with any admin role. Open **Change password** in the header (the key icon on small screens), or go to `/console/change-password`. This option is hidden when you sign in with an API key.

1. Enter your current password, then enter the new password twice. The **master** realm's password policy, history and breach checks apply, whichever realm you have open. The form shows any rules the new password fails.
2. Select **Change password**. If you have a second factor and last verified it more than 15 minutes ago, [verify it again](/security/admin-mfa#recent-mfa-for-sensitive-actions-step-up) when prompted.
3. Wait for the confirmation. This console stays signed in. Your other console sessions end, along with your master realm sessions and refresh tokens, including offline tokens.

### First run

On a fresh install, sign in as a super-admin (the initial admin, or with the API key) and open **`/console/setup`**: a six-step wizard that takes you to a working login. See [Your First Application](/guides/first-app).

The wizard is for super-admins only, and it runs once: after it is completed or skipped, the page says setup is already complete and links to the console.

---

## Layout

The console has two levels of navigation.

**Global**, always visible:

| Section            | What it's for                                                              |
| ------------------ | -------------------------------------------------------------------------- |
| **Dashboard**      | Instance overview                                                          |
| **Realms**         | List of realms, and the entry point to everything below                    |
| **Admin Accounts** | Admins, their roles, and the realms each realm-admin manages (super-admin) |
| **Plugins**        | Installed plugins, enable and disable (super-admin)                        |
| **System Status**  | Health of the server and its dependencies (super-admin)                    |
| **Upgrade**        | Version upgrades — see [Upgrading](/deployment/upgrading) (super-admin)    |

What you see and can change depends on your admin role — see [Admin Roles](/getting-started/admin-roles).

**Per-realm**, once you pick a realm. Almost all configuration lives here, because almost everything in Idenplane is scoped to a realm.

---

## Inside a realm

### Identity

| Section                | What you manage                                                                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Users**              | Accounts, credentials, attributes, role assignments                                                                                                                              |
| **Groups**             | Group hierarchy and group-level role mappings                                                                                                                                    |
| **Roles**              | Realm roles. A client's own roles are on the client's page (**Client roles**): create, rename, describe, delete and make them composite; assign them on a user's or group's page |
| **Service Accounts**   | Machine identities for client-credentials flows                                                                                                                                  |
| **Non-Human Identity** | Workload identities, with their own analytics view                                                                                                                               |
| **Organizations**      | Multi-tenant grouping of users within a realm: members, invitations (emailed, accepted by the user), MFA policy. See [Organizations](../guides/organizations.mdx)                    |

On a user's profile, clear the email or either name and save to remove it. On a group's settings page, choose **None (top-level)** to remove its parent. Role names may include `#`, `?` or `/`.

### Applications

| Section                | What you manage                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| **Clients**            | OAuth 2.0 clients — redirect URIs, flows, secrets                                                   |
| **Proxy Applications** | Apps protected by forward authentication behind your proxy                                          |
| **SAML Providers**     | SAML service providers: applications that sign in through Idenplane as their SAML identity provider |
| **Client Scopes**      | Reusable scope definitions mapped onto clients. Names are read-only after creation                                                      |
| **Authorization**      | Fine-grained authorization policies                                                                 |
| **Custom Attributes**  | Extra user fields, and how they surface in tokens                                                   |
| **SCIM**               | SCIM 2.0 provisioning endpoints                                                                     |

### External identity

| Section                | What you manage                                                                  |
| ---------------------- | -------------------------------------------------------------------------------- |
| **Identity Providers** | OpenID Connect, OAuth 2.0 and SAML 2.0 providers for social and enterprise login |
| **User Federation**    | External user stores                                                             |

To remove an optional setting, empty its field and save. This works for a client's back-channel logout URL, an LDAP search filter, optional identity provider URLs, and the display name and description fields that the form allows you to leave blank. Leaving an identity provider’s **Default Scopes** blank restores `openid email profile`.

### Sign-in behaviour

| Section                    | What you manage                                      |
| -------------------------- | ---------------------------------------------------- |
| **Auth Flows**             | The steps a user goes through when authenticating    |
| **Registration Settings**  | Whether self-registration is open, and on what terms |
| **Registration Fields**    | Which fields the registration form collects. Field names are read-only after creation          |
| **Registration Approvals** | Paged queue of sign-ups awaiting an admin decision         |
| **Consent Categories**     | Consent grouping                                     |
| **Consent Statistics**     | How users answered consent prompts                   |

### Operations

| Section              | What you manage                                                       |
| -------------------- | --------------------------------------------------------------------- |
| **Sessions**         | Active sessions, with the ability to revoke                           |
| **Events**           | Authentication events                                                 |
| **Admin Events**     | Administrative actions, separately from user events                   |
| **Risk Dashboard**   | Continuous-verification signals and risk scoring                      |
| **Risk Policies**    | What the risk engine does about them                                  |
| **Webhooks**         | Outbound event delivery                                               |
| **Migration Wizard** | Import from Keycloak, Auth0, Zitadel or Authentik (super-admins only) |

Use **Previous** and **Next** to move through login events, admin events and a webhook's delivery log. The event counts describe the current page. Registration Approvals shows the total pending count.

---

## Realm settings

The realm **Overview** page holds the settings that apply to the realm as a whole, grouped into tabs:

| Tab            | Covers                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------- |
| **General**    | Name, display name, enabled state                                                                   |
| **Tokens**     | Access and refresh token lifespans, session timeouts                                                |
| **Email**      | SMTP configuration and templates                                                                    |
| **SMS**        | SMS provider configuration                                                                          |
| **Security**   | Password policy, brute-force protection, MFA requirements                                           |
| **Events**     | Which events are recorded, and for how long                                                         |
| **Theme**      | Theme selection                                                                                     |
| **Magic Link** | Passwordless sign-in on the login page: an emailed link and/or code ([guide](/guides/passwordless)) |
| **Locale**     | Default locale                                                                                      |

These settings have no environment-variable equivalents, with two exceptions: when a realm leaves its CAPTCHA secret or its SMS provider credentials empty, the server falls back to `RECAPTCHA_SECRET_KEY` / `HCAPTCHA_SECRET_KEY` and the SMS provider variables in [Environment Variables](/configuration/environment-variables).

---

## Languages

The console itself is available in **English** and **Arabic (العربية)**, with a right-to-left layout in Arabic.

- **Switching.** Use the language menu in the header, or on the login page before signing in. The page changes language at once, without a reload.
- **Default.** The first time, the console follows the browser: Arabic if the browser's preferred language is Arabic, English otherwise. Your choice is then kept in the browser (`localStorage`), per browser and not per admin account.
- **What stays as it is.** Protocol and product names (OAuth, OpenID Connect, SAML, SCIM, LDAP, JWT, …), role names (`super-admin`, `realm-admin`, `view-only`) and values you enter or copy (client IDs, URLs, scopes, claim names, JSON) stay in Latin script and left-to-right. Numbers use Latin digits in both languages, so IDs, counts and log lines match these docs. Messages that come from the server, such as validation errors, are in English. Event types keep the names the server sends (`user.login`, `LOGIN_ERROR`); the descriptions of webhook event types are translated by the console, which shows the server's English description for an event type it does not know yet.
- **Not the same as realm languages.** This setting changes only the console. The language of a realm's login pages and emails is set per realm (**Locale** tab above) and per user.

**Adding a language.** The console's strings live in `admin-ui/src/i18n/locales/<language>/`, one JSON file per area of the console. To add one: copy the `en` folder to the new language code, translate the values (keep the keys and the `{{placeholders}}`), and add the language to `admin-ui/src/i18n/languages.ts`. A test checks that the new files have exactly the English keys and the plural forms the language needs. See the [admin console README](https://github.com/idenplane/idenplane/blob/dev/admin-ui/README.md#languages) for the details.

---

## Next steps

<div className="row">

[**Your First Application**](/guides/first-app)
Register a client and sign a user in

[**Configuration**](/getting-started/configuration)
Environment variables and server options

[**API Reference**](/api)
Everything the console does, over HTTP

</div>
