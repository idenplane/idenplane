---
id: versioning-and-support
title: Versioning and Support
description: How Idenplane numbers its releases, which versions receive security fixes, how features are deprecated, and which versions of PostgreSQL, Node.js, Redis, Kubernetes and the SDKs each release was tested with.
---

# Versioning and Support

Idenplane has one maintainer. This page describes what that maintainer actually does with releases, not an aspiration. Where something is not tested, the page says so.

## Version numbers

### The server: SemVer from 1.0

From 1.0.0 the server follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html):

- **A major release** (1.x → 2.0.0) is the only release that removes a feature or makes a breaking change to the versioned admin API (`/api/v1`, see [The versioned admin API](#the-versioned-admin-api-apiv1)), the OAuth 2.0, OpenID Connect and SAML endpoints, or the configuration.
- **A minor release** (1.0.0 → 1.1.0) adds features and can add database migrations, which are applied on start. It does not break what a 1.0 client or deployment relies on. When you need to do something before or after upgrading, the release's entry in the [CHANGELOG](https://github.com/idenplane/idenplane/blob/main/CHANGELOG.md) has a **Before you upgrade** section. Read it before you upgrade, every time.
- **A patch release** (1.0.0 → 1.0.1) is for fixes. It does not add features. A security fix can still change the behaviour that *was* the vulnerability. Before 1.0, 0.8.1 for example made the setup wizard require an admin login and stopped defaulting `ADMIN_PASSWORD` to `admin`. When a patch changes behaviour like that, it has a **Before you upgrade** section too.
- Every release entry says whether you need to do anything. Look for a line such as "No configuration or upgrade steps are needed when coming from 0.9.0."
- Some upgrades cannot be rolling. 0.8.0 encrypted stored secrets that older versions cannot read, so the old version had to be stopped first. The CHANGELOG says so when this is the case.

If you skip versions, read the **Before you upgrade** notes of every release in between, not just the one you are moving to. Database migrations are applied in order on start, but the manual steps are yours.

Before 1.0 the server was at `0.MINOR.PATCH`, and a minor release (0.8.0 → 0.9.0) could change behaviour and remove things. If you upgrade from a 0.x release, read the **Before you upgrade** notes of every release up to 1.0.0.

1.0 is the first stable release. It versions the admin API under `/api/v1` (see [The versioned admin API](#the-versioned-admin-api-apiv1)) and removes the OAuth 2.0 password grant and the admin API's deprecated paging names (see [Deprecation](#deprecation)).

### SDKs and other packages

The SDKs and tools are released separately from the server, each from its own git tag (see [Releasing](/contributing/releasing)). Most are past 1.0, for example `idenplane-sdk` 2.3.1 and `idenplane-java-core` 1.4.0. They follow ordinary SemVer: a patch fixes bugs, a minor adds API or moves a dependency that consumers inherit, and a major breaks consumers of that package.

The SDKs speak standard OAuth 2.0 and OpenID Connect to the server. They are not tied to a server version.

### The Helm chart

The chart in `helm/idenplane` has its own SemVer `version`. Its `appVersion` is the server version it deploys by default. The release check (`release-version-check.yml`) refuses a server tag unless `package.json`, the chart's `appVersion` and the CHANGELOG agree.

## Which versions get security fixes

| Version | Security fixes |
|---|---|
| The latest release (today 1.9.0) | Yes |
| Every earlier release, including earlier patches of the same minor | No. Upgrade to the latest release. |

Fixes are released as a new version cut from `main`. There are no maintenance branches and no backports to older minors. With one maintainer and minor releases that have come days or weeks apart, a support window for older lines is not something the project can honestly offer yet. If that changes, this page will say so before it applies.

The latest release of each SDK gets fixes. Earlier SDK versions do not.

When a release fixes a vulnerability:

- its CHANGELOG entry has a **Security** section;
- a [GitHub Security Advisory](https://github.com/idenplane/idenplane/security/advisories) names the affected and the fixed versions;
- the release summary says how urgent the upgrade is.

To report a vulnerability, see [`SECURITY.md`](https://github.com/idenplane/idenplane/blob/main/SECURITY.md).

## Deprecation

### How a feature is deprecated

1. The CHANGELOG entry of the release that deprecates it says so, and the docs page for the feature carries a deprecation note naming what to use instead.
2. A deprecated feature keeps working until the next major release. It is removed in a major release, never in a minor or a patch (before 1.0 it could go in a minor release), and the removal is listed under **Removed** and in **Before you upgrade**.
3. The exception is a feature that cannot be kept without leaving users exposed. Such a feature can change or go in the release that fixes the vulnerability, as the anonymous setup wizard did in 0.8.1.

Removed in 1.0:

- the OAuth 2.0 password grant (`grant_type=password`, with its `mfa_otp` continuation; deprecated by OAuth 2.1 in 0.2.0, removal announced in 0.32.0). The token endpoint now answers it `unsupported_grant_type`. Use the authorization code grant with PKCE for apps that sign a user in, the device authorization grant for devices without a convenient browser, and client credentials for a service acting for itself. See [Password grant (removed in 1.0)](/guides/authentication#password-grant-deprecated).
- the admin API's deprecated paging names (`page`, `limit`, `offset`, `skip`, `take`; deprecated in 0.32.0). Every paged list refuses them with `400`. Use `first` and `max`.

Deprecated, with no removal release set:

- the implicit flow setting on clients;
- `isDefault` on authentication flows, which is informational only (see [Custom Auth Flows](/guides/auth-flows)).

### Deprecation headers

Where a deprecated feature is an HTTP request, its responses say so in headers that a client can log or alert on:

- `Deprecation` ([RFC 9745](https://www.rfc-editor.org/rfc/rfc9745)), a Structured Field Date: `@` and the Unix time the feature was deprecated, e.g. `Deprecation: @1774483200` (2026-03-26).
- `Link` with `rel="deprecation"` and `type="text/html"`, pointing to the docs that explain the deprecation and what to use instead.
- `Sunset` ([RFC 8594](https://www.rfc-editor.org/rfc/rfc8594)), an HTTP date, only once a release sets the removal date.

No endpoint sends them today. The token endpoint sent `Deprecation` and `Link` (CORS-exposed, with no `Sunset`) for the password grant until 1.0 removed the grant; a future deprecation will say in its CHANGELOG entry whether browser clients can read the headers. The obsolete `Warning` header ([RFC 9111 §5.5](https://www.rfc-editor.org/rfc/rfc9111#section-5.5)) is not used; up to 0.30.0 the password grant sent `Warning: 299` and `Deprecation: true`.

### The versioned admin API (`/api/v1`)

From 1.0 the admin API is versioned: `/api/v1/admin/...` is its stable, documented path. Every admin route is served there: realms, users, groups, roles, clients, identity providers, events and admin events, keys, webhooks, organizations, NHI, migration and import, plugins, upgrades, the system endpoints and the admin console's own `/admin/auth/...`. The [API reference](../api/index.mdx) (`/api`, `/api-json` and `openapi.yaml`) lists the admin endpoints at their `/api/v1` paths.

`/api/v1` covers the admin API only. These keep their paths and are not served under `/api/v1`:

- the OAuth 2.0, OpenID Connect and SAML endpoints (`/realms/{realm}/protocol/...`), the well-known documents, the token, device and broker endpoints;
- SCIM (`/scim/v2/...`), the account console and API, and the hosted login, registration and consent pages;
- health checks and `/metrics`;
- the few admin endpoints outside `/admin`: the setup wizard (`/setup-wizard/...`) and the review of pending registrations and the registration fields (`/realms/{realm}/registration/...`).

`/admin/...` stays. It is the same API, not a copy: a request to `/api/v1/admin/x` is handled as `/admin/x`, by the same route, with the same authentication, permissions, body limits, rate limits and responses, and it is recorded in the admin event trail under its `/admin/x` path. `/admin/...` is the Keycloak-compatible path that the admin console, the CLI, the MCP server and the SDKs use, and it is not deprecated. New clients should use `/api/v1/admin/...`.

What the version promises: within `/api/v1` the admin API changes only in ways that keep existing clients working. A release can add endpoints, optional parameters and response fields (ignore fields you do not know). Removing or renaming an endpoint, a parameter or a field, making a parameter required or changing what a response means is a breaking change. It is deprecated first, under the policy above, and is not made in `/api/v1`. The exception is the one above: a feature that cannot be kept without leaving users exposed. Everything else on this page, such as the deprecation of the password grant, applies to both paths alike.

Before 1.0 the admin API had no version in its path, nothing was served under `/api/v1`, and breaking changes to it followed the deprecation policy with at least one minor release of notice.

Up to 0.29.0, successful `/admin/...` responses carried `Deprecation` and `Sunset` headers (a 2027 deprecation date and a 2028 sunset) although no versioned admin API existed to move to. 0.30.0 stopped sending them: the admin API is not deprecated.

## Compatibility matrix

Each value below comes from the release's tag in the repository or from its CI run. "Tested" means a CI job ran it. Anything else is marked.

| Server | Helm chart | `idenplane-sdk` tested in CI | Node.js | PostgreSQL | Redis | Kubernetes (CI) |
|---|---|---|---|---|---|---|
| 1.9.0 | 0.38.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, request throttle tested | 1.37.0 (kind) |
| 1.8.0 | 0.37.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, request throttle tested | 1.37.0 (kind) |
| 1.7.0 | 0.36.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, request throttle tested | 1.37.0 (kind) |
| 1.6.1 | 0.35.1 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, request throttle tested | 1.37.0 (kind) |
| 1.6.0 | 0.35.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.5.0 | 0.34.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.4.0 | 0.33.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.3.0 | 0.32.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.2.0 | 0.31.0 | 2.2.0 (Next.js and vanilla JS examples) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.1.0 | 0.30.0 | 2.0.1 (Next.js example), 2.2.0 (vanilla JS example) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.0.1 | 0.29.1 | 2.0.1 (Next.js example), 2.2.0 (vanilla JS example) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 1.0.0 | 0.29.0 | 2.0.1 (Next.js example), 2.2.0 (vanilla JS example) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.32.0 | 0.28.0 | 2.0.1 (Next.js example), 2.2.0 (vanilla JS example) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.31.0 | 0.27.0 | 2.0.1 (Next.js example), 2.2.0 (vanilla JS example) | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.30.0 | 0.26.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.29.0 | 0.25.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.28.0 | 0.24.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.27.0 | 0.23.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.26.0 | 0.22.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.25.0 | 0.21.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.24.0 | 0.20.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.23.0 | 0.19.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.22.0 | 0.18.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.21.0 | 0.17.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.20.0 | 0.16.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.19.0 | 0.15.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.18.0 | 0.14.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.17.0 | 0.13.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.16.0 | 0.12.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.15.0 | 0.11.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.14.2 | 0.10.2 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.14.1 | 0.10.1 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.14.0 | 0.10.0 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.13.1 | 0.9.1 | 2.0.1 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.13.0 | 0.9.0 | 2.0.0 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.12.0 | 0.8.0 | 2.0.0 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.11.1 | 0.7.1 | 2.0.0 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.11.0 | 0.7.0 | 2.0.0 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.10.1 | 0.6.1 | 1.2.0 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.10.0 | 0.6.0 | 1.2.0 | 24 | 16 tested, 17 in the chart; image has 16, 17 and 18 clients | 7, not tested at runtime | 1.37.0 (kind) |
| 0.9.1 | 0.5.1 | 1.2.0 | 24 | 16 tested, 17 in the chart | 7, not tested at runtime | 1.35.0 (kind) |
| 0.9.0 | 0.5.0 | 1.2.0 | 24 | 16 tested, 17 in the chart | 7, not tested at runtime | 1.35.0 (kind) |
| 0.8.1 | 0.4.1 | 1.2.0 | 24 | 16 tested, 17 in the chart | 7, not tested at runtime | 1.35.0 (kind) |
| 0.8.0 | 0.4.0 | 1.2.0 | 24 | 16 tested, 17 in the chart | 7, not tested at runtime | 1.35.0 (kind) |

Where each column comes from:

- **Helm chart:** `version` in `helm/idenplane/Chart.yaml` at the release tag.
- **`idenplane-sdk`:** the version in `packages/idenplane-js/package.json` at the tag. CI's *SDK Integration Tests* job runs that SDK, built from the same commit, against the server built from the same commit. Other SDKs (Go, the MCP server) are tested the same way. The rest have unit tests only.
- **Node.js:** the Docker image is built `FROM node:24-alpine3.24`, and every CI job uses Node 24. The server's `package.json` has no `engines` field. Node 22 is not tested, though the admin console declares `node >= 22.22.0` for its build. Use 24.
- **PostgreSQL:** CI and the compose files use `postgres:16-alpine`. The *Helm install (kind)* job installs the chart with its bundled database, which is `postgres:17-bookworm`, so 17 is exercised there. PostgreSQL 16 or later is required. 15 and earlier are not supported, and neither is any other database.
- **Redis** is optional. The Compose files and the chart use `redis:7-alpine`. CI tests the request throttle against Redis 7 and renders the chart with Redis enabled. It does not run the full server with Redis in end-to-end tests.
- **Kubernetes:** the *Helm install (kind)* job uses whatever node image the `helm/kind-action` default provides. The version is not pinned. In the runs for 0.8.0, 0.8.1, 0.9.0 and 0.9.1 it was kind v0.31.0 with `kindest/node:v1.35.0`; for 0.10.0, kind v0.33.0 with `kindest/node:v1.37.0`. The chart sets no `kubeVersion`. No other Kubernetes version is tested.

:::note PostgreSQL client in the image
From 0.10.0 the image ships the PostgreSQL **16, 17 and 18** clients side by side (`ARG PG_CLIENT_MAJORS` in the `Dockerfile`). The built-in [upgrade API](/deployment/upgrading) reads the server's major version and uses the matching `pg_dump` and `pg_restore`, so it works with the compose files' PostgreSQL 16 and the chart's bundled PostgreSQL 17 alike. It still refuses to run when no matching client is installed. Up to 0.9.1 the image had only the 16 client.
:::
