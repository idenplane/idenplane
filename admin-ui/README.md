<p align="center">
  <img src="https://idenplane.com/logo.svg" alt="Idenplane" width="60" />
</p>

<h2 align="center">Idenplane Admin Console</h2>

<p align="center">
  <strong>Full-featured web dashboard for managing your Idenplane instance.</strong><br />
  <sub>Built with React 19, Vite 7, Tailwind CSS 4, and React Query.</sub>
</p>

---

## Overview

The Admin Console is a single-page application served at `/console` that provides complete management of all Idenplane resources. It communicates with the backend via REST API using either an admin API key or credential-based JWT authentication.

### Capabilities

| Area | What You Can Do |
|------|----------------|
| **Dashboard** | Overview of realms, users, clients, and recent activity |
| **Realms** | Create, configure, theme, import/export realms (General, Tokens, Login, Email, Brute Force, Theme) |
| **Users** | Full CRUD, password reset, MFA management, role/group assignments, session viewer |
| **Clients** | OAuth2 client management — settings, credentials, scope assignments, service account config |
| **Roles** | Realm-level and client-level role management |
| **Groups** | Hierarchical groups with member and role management |
| **Client Scopes** | Scope definitions with protocol mapper configuration |
| **Sessions** | View and revoke active user sessions across all clients |
| **Events** | Login event log and admin action audit trail with filtering |
| **Identity Providers** | Configure OIDC and SAML social login providers (Google, GitHub, Azure AD, etc.) |
| **User Federation** | LDAP/AD directory sync configuration with test connection and sync triggers |
| **SAML Providers** | SAML Service Provider registration for IdP mode |

---

## Development

```bash
# Install dependencies
npm install

# Start dev server (proxies API to http://localhost:3000)
npm run dev

# Type check
npx tsc --noEmit

# Lint
npm run lint

# Production build
npm run build
```

The dev server runs on `http://localhost:5173` and proxies `/admin`, `/auth`, `/realms`, `/health`, and `/metrics` to the backend at `http://localhost:3000`.

---

## Tech Stack

| Library | Purpose |
|---------|---------|
| **React 19** | UI framework |
| **React Router 7** | Client-side routing |
| **TanStack React Query** | Server state management, caching, and mutations |
| **Axios** | HTTP client with interceptors for auth headers |
| **Tailwind CSS 4** | Utility-first styling |
| **Vite 7** | Build tool and dev server |
| **TypeScript 5.9** | Type safety |

---

## Project Structure

```
admin-ui/src/
├── api/                    # API client functions (one file per resource)
│   ├── clients.ts
│   ├── groups.ts
│   ├── identityProviders.ts
│   ├── realmImportExport.ts
│   ├── realms.ts
│   ├── roles.ts
│   ├── samlServiceProviders.ts
│   ├── sessions.ts
│   ├── userFederation.ts
│   └── users.ts
├── components/             # Reusable components
│   ├── ConfirmDialog.tsx   # Confirmation modal
│   ├── Layout.tsx          # App shell with sidebar navigation
│   └── PasswordInput.tsx   # Password input with visibility toggle
├── hooks/
│   └── useAuth.ts          # Authentication hook (API key + credential login)
├── pages/                  # Route page components
│   ├── DashboardPage.tsx
│   ├── LoginPage.tsx
│   ├── clients/            # ClientList, ClientCreate, ClientDetail
│   ├── client-scopes/      # ClientScopeList, ClientScopeCreate, ClientScopeDetail
│   ├── events/             # LoginEvents, AdminEvents
│   ├── groups/             # GroupList, GroupCreate, GroupDetail
│   ├── identity-providers/ # IdpList, IdpCreate, IdpDetail
│   ├── realms/             # RealmList, RealmCreate, RealmDetail
│   ├── roles/              # RoleList
│   ├── saml/               # SamlSpList, SamlSpCreate, SamlSpDetail
│   ├── sessions/           # SessionList
│   ├── user-federation/    # FederationList, FederationCreate, FederationDetail
│   └── users/              # UserList, UserCreate, UserDetail
├── types/
│   └── index.ts            # Shared TypeScript interfaces
├── utils/
│   └── getErrorMessage.ts  # API error extraction helper
├── App.tsx                 # Route definitions
├── main.tsx                # React entry point
└── index.css               # Tailwind imports
```

---

## Authentication

The console supports two login methods:

1. **Admin API Key** — Stored in `sessionStorage` as `adminApiKey`, sent via the `x-admin-api-key` header
2. **Admin Credentials** — Posts to `/auth/login` on the master realm, stores JWT in `sessionStorage` as `adminToken`, sent via `Authorization: Bearer` header

Both methods are configured in `useAuth.ts` and applied to all requests via Axios interceptors.

---

## Languages

The console is translated into English (the source) and Arabic, with a right-to-left layout in Arabic. The runtime is a small typed helper in `src/i18n/` (no library).

### Files

```
src/i18n/
├── languages.ts             # the language list (code, own name, dir, Intl locale)
├── core.ts                  # store, lazy loading, lookup, plurals
├── index.ts                 # useT, useLanguage, setLanguage, … (import from here)
├── format.ts                # Intl helpers: useFormat(), formatDate(), …
├── resources.ts             # types every key from the English files
├── locales/en/<area>.json   # English, the source (shell namespaces bundled, the rest lazy)
├── locales/ar/<area>.json   # Arabic: fetched when chosen, area by area
├── untranslated-areas.txt   # areas the lint check skips (none since 0.30.0)
└── GLOSSARY.md              # Arabic terms; read it before translating
```

### Namespaces: one per area

Each area of the app has its own namespace, that is its own `en/<area>.json` and `ar/<area>.json`. The namespace is the directory name in kebab-case, shared by `src/pages/<area>` and `src/components/<area>` (`src/pages/users` and `src/components/users` both use `users`; `src/components/SetupWizard` uses `setup-wizard`). Every namespace already exists, empty until translated, and is registered in `resources.ts`, so translating an area only edits its own two JSON files.

The shell has its own namespaces:

| Namespace   | Used by                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `common`    | Shared words: actions (Save, Cancel, Delete, Search…), statuses (Enabled, Loading…), generic errors, `ConfirmDialog` |
| `layout`    | `Layout`, navigation, `Breadcrumbs`, `LanguageSwitch`, `ErrorBoundary`, `ForbiddenNotice`, `PermissionGate`, `StepUpPrompt`, `PasswordInput`, `PageFallback`, `NotFoundPage`, role labels |
| `login`     | `LoginPage`                                                                                          |
| `dashboard` | `DashboardPage`, `src/components/dashboard`                                                          |
| `ui`        | `src/components/ui` (no text today)                                                                  |

These five are bundled with the app. Every other namespace is a small chunk of its own, in English as in Arabic, fetched the first time a component calls `useT` with it; the component suspends meanwhile, which the page's `<Suspense>` (the lazy route's `PageFallback`) already covers. So a page's text does not grow the initial bundle.

Add to `common` only a word that many areas really share. Text used by one area goes in that area's namespace, even if another area has the same English words.

### Translating a component

```tsx
import { useT, useFormat } from '../../i18n';
import { Ltr } from '../../components/ui';

export default function ClientList() {
  const { t, rich } = useT('clients');           // this area's namespace
  const format = useFormat();
  return (
    <>
      <h1>{t('list.title')}</h1>                                {/* "Clients" */}
      <p>{t('list.count', { count: clients.length })}</p>       {/* plural */}
      <p>{rich('list.created', { id: <Ltr>{clientId}</Ltr> })}</p>
      <time>{format.dateTime(client.createdAt)}</time>
      <Button>{t('common:actions.save')}</Button>              {/* shared word */}
    </>
  );
}
```

- **Keys** are flat strings with dots for grouping, camelCase segments: `"list.title"`, `"form.redirectUris.hint"`. A key that is not in the English file is a `tsc` error.
- **`t(key, vars)`** returns a string; `{{name}}` in the value is replaced by `vars.name`. Use it for attributes too: `placeholder={t('form.namePlaceholder')}`, `aria-label={t('actions.delete', { name })}`.
- **Plurals.** Pass `count` and write the forms with suffixes: English needs `_one` and `_other`; Arabic needs all six, `_zero`, `_one`, `_two`, `_few`, `_many`, `_other` (from `Intl.PluralRules('ar')`: 0 / 1 / 2 / 3–10 / 11–99 / 100+). A form may spell the number out (`"عنصران"`) and leave out `{{count}}`. Example: `items_*` in `common.json`. Do not build plurals with `count === 1 ? … : …`.
- **Text with markup** (a link or bold word inside a sentence) goes through `rich(key, values)`: the value marks the part with a tag, `"Click <b>Save</b> to apply."`, and `values` maps the tag to a render function, `{ b: (chunks) => <strong>{chunks}</strong> }`. `{{name}}` in `rich` may also be a React node. Tags do not nest. Never split a sentence into several keys.
- **Outside components** (utilities, class components) use `translate('clients', 'key', vars)`; prefer `useT` in components, since it re-renders on a language switch and loads the namespace. `translate` does not load anything: call it only for a shell namespace, or from code that runs while a component of that area is on screen (an event handler, a mutation callback).
- **Server messages** (`getErrorMessage(err)`, API validation errors, event types) are shown as the server sends them, in English. Only the fallback text is translated: `getErrorMessage(err, t('errors.saveFailed'))`.
- **Dates and numbers** go through `useFormat()` (or the plain `formatDate`, `formatDateTime`, `formatTime`, `formatNumber`, `formatPercent`, `formatRelativeTime`, `formatDuration`, `weekdayNames`, `formatList`), never `toLocaleString()` or hand-written English ("5m ago"). Arabic uses Latin digits (`ar-u-nu-latn`).

### Right-to-left

The layout uses logical Tailwind utilities, so it mirrors by itself: use `ms-`/`me-`, `ps-`/`pe-`, `start-`/`end-`, `text-start`/`text-end`, `rounded-s`/`rounded-e`, `border-s`/`border-e`, never `ml-`, `pl-`, `left-`, `text-left`, `rounded-l`, `border-r` (all of `src/` was converted). Inline styles likewise: `paddingInlineStart`, not `paddingLeft`. Exceptions that stay physical on purpose: centering (`left-1/2 -translate-x-1/2`) and positions computed from the mouse.

- **Values that read left-to-right** (code, JSON, URLs, IDs, client IDs, emails, secrets, claim names, scopes) inside translated text: wrap them in `<Ltr>` from `components/ui` (`<bdi dir="ltr">`; `<Ltr as="div">` for a block). Inputs and textareas for such values take `dir="ltr"`. `index.css` already isolates `code`, `pre`, `kbd`, inline `span.font-mono`, `textarea.font-mono` and URL/email inputs.
- **Icons that point** (chevrons, arrows, back, logout) are mirrored in RTL: `Icons.ChevronR`, `ChevronL`, `ArrowR` and `Logout` do it themselves; a hand-written SVG arrow takes `rtl:-scale-x-100`. A toggle knob moved with `translate-x-5` also needs `rtl:-translate-x-5`.
- **Arrows in text**: in Arabic strings write the arrow that points the way the text reads (`←` for "next", `→` for "back"); Unicode arrows are not mirrored.
- **Letter-spacing** (`tracking-*`) is turned off in Arabic by `index.css`: it breaks the joins between letters.
- The **auth-flow editor canvas** follows the page direction: its steps run top to bottom and the connector lines are vertical, so nothing in it depends on the reading direction.

### The untranslated-text check

`npm run lint` (also run in CI) fails on text a user reads written as a literal: JSX text, the attributes `placeholder`, `title`, `alt`, `aria-label` and similar, the text props of our components (`label`, `hint`, `description`, `message`, `confirmText`, …), and messages passed to `setError(…)`-style setters or as the fallback of `getErrorMessage`. It allows text without letters, the names in `ALLOWED_WORDS` (`OAuth`, `SAML`, `JWT`, …), single code-like tokens (URLs, emails, `snake_case`, `kebab-case` IDs), and anything inside `<code>`, `<pre>`, `<kbd>`, `<Ltr>` or an element with `translate="no"`. The rule is `eslint-rules/no-literal-ui-text.js`.

The check also flags a literal message given to `new Error(…)` (or any `…Error`), in `.ts` files as well as `.tsx`: pages show `err.message`, so it is UI text. An error only a developer can see (a hook used outside its provider) takes an `eslint-disable-next-line idenplane-i18n/no-literal-ui-text` comment that says so.

`src/i18n/untranslated-areas.txt` lists the directories not translated yet, one per line, sorted (lines starting with `#` are comments); the check skips them. **When you translate an area, remove its line** (and nothing else) and make `npm run lint` pass. Since 0.30.0 no area is listed and the check covers all of `src/`; the file stays for a large new area whose translation lands in several changes. To see what is left in an area, run the check on it alone, for example:

```bash
grep -v '^src/pages/clients$' src/i18n/untranslated-areas.txt > /tmp/areas && cp /tmp/areas src/i18n/untranslated-areas.txt
npx eslint src/pages/clients
```

### The key-parity test

`src/i18n/__tests__/parity.test.ts` (part of `npm test`) checks, per namespace, that every language other than English has exactly the English keys (none missing, none extra), the same `{{variables}}` and `<tags>` in each value, the plural forms its `Intl.PluralRules` needs, no empty values, and no private IP addresses (use 203.0.113.x, 198.51.100.x or 2001:db8:: in examples). Add the English and the Arabic key in the same change.

### Tests

Tests render in English, as before, and query the English text; `src/test/setupTests.ts` loads every English namespace first, so nothing suspends in a test. `src/i18n/__tests__` covers the runtime; to render a component in Arabic in a test, `await setLanguage('ar')` and call `resetI18nForTests()` (from `src/i18n/core`) in `afterEach`.

### Adding a language

1. Copy `src/i18n/locales/en/` to `src/i18n/locales/<code>/` and translate the values.
2. Add the language to `LANGUAGES` in `src/i18n/languages.ts`: its code, its own name, `dir` and the `Intl` locale. If its script needs a font Inter lacks, add a self-hosted fontsource package to `LANGUAGE_ASSETS` and to `--font-sans` in `index.css`.
3. `npm test` checks the new files against English; `npm run build` makes each file its own lazy chunk.

---

## Build & Deployment

Running `npm run build` outputs to `dist/`. During the full project build (`npm run build:all` from the root), this directory is copied to `dist/admin-ui/` in the backend. The NestJS server then serves it as a static SPA at `/console`.

In Docker, the multi-stage build handles this automatically — the admin console is built and bundled into the final production image.

---

<p align="center">
  Part of <a href="https://idenplane.com">Idenplane</a> — Open-source Identity & Access Management
</p>
