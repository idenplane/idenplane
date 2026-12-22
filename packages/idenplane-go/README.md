<p align="center">
  <img src="https://idenplane.com/logo.svg" alt="Idenplane" width="60" />
</p>

<h2 align="center">idenplane-go</h2>

<p align="center">
  <strong>Official server-side Go SDK for <a href="https://idenplane.com">Idenplane</a></strong><br />
  <sub>Access-token verification and <code>net/http</code> middleware for Go APIs, OIDC discovery, and admin management (users, roles, groups) against the Idenplane Admin API.</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/go-1.24%2B-00ADD8" alt="Go 1.24+" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT" />
</p>

---

## Before you start

[Create realm `my-realm` and a test user](https://docs.idenplane.com/guides/first-app). For the API example, [register an API client](https://docs.idenplane.com/guides/protecting-an-api) with resource identifier `http://localhost:8080` and assign `orders:read` to the client that requests tokens. Leave the API client's redirect URIs, web origins, and post-logout redirect URIs empty. The API listens on port 8080.

## Install

In a new project directory, run `go mod init example.com/idenplane-demo` first.

```bash
go get github.com/idenplane/idenplane/packages/idenplane-go@latest
```

The admin examples use `AdminAPIKey` and the corrected password reset body. They need Go SDK v1.2.0 or later, which is what `go get` installs.

After adding the SDK import in `main.go`, run `go mod tidy` to record the SDK as a direct dependency. Run the example with `go run .`.

SDK versions follow the server releases.

Requires Go 1.24 or newer. One dependency: [go-jose](https://github.com/go-jose/go-jose) v4 (no dependencies of its own), used by the token verifier.

---

## Quick start

Save this as `main.go` and supply your admin API key in `ADMIN_API_KEY`.

```go
package main

import (
	"context"
	"fmt"
	"log"
	"os"

	idenplane "github.com/idenplane/idenplane/packages/idenplane-go"
)

func main() {
	client := idenplane.NewClient(idenplane.Config{
		ServerURL:  "http://localhost:3000",
		Realm:      "my-realm",
		ClientID:   "my-app",
		AdminAPIKey: os.Getenv("ADMIN_API_KEY"),
	})

	ctx := context.Background()

	user, err := client.Users.Create(ctx, idenplane.CreateUserRequest{
		Username: "sdk-demo",
		Email:    "sdk-demo@example.com",
		Enabled:  true,
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("created user", user.ID)
}
```

`NewClientWithDefaults(serverURL, realm, clientID)` is a shorthand for the common case where you don't need to override `Scopes`, `HTTPClient`, `DiscoveryTTL`, or `HTTPTimeout`.

`ServerURL` must be `https://` unless the host is a loopback address (`localhost`, `127.0.0.1`, `::1`) or `Config.AllowInsecureHTTP` is explicitly set — plaintext HTTP would otherwise expose admin credentials.

---

## Protecting an API with access tokens

`idenplane.NewVerifier` validates the access tokens an Idenplane realm issues, so a Go API can accept them on its routes. `Verifier.Middleware` is `net/http` middleware that puts the token's claims in the request context.

Save this example as `main.go`. For `/admin`, [assign the `admin` realm role](https://docs.idenplane.com/guides/authorization#assigning-roles-to-users) to the test user and request the `roles` scope. The access token includes `realm_access` and `resource_access` when that scope is granted.

```go
package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"

	idenplane "github.com/idenplane/idenplane/packages/idenplane-go"
)

func main() {
	ctx := context.Background()

	verifier, err := idenplane.NewVerifier(ctx,
		idenplane.IssuerURL("http://localhost:3000", "my-realm"),
		idenplane.WithAudience("http://localhost:8080"),
	)
	if err != nil {
		log.Fatal(err) // discovery or the realm's keys could not be fetched
	}

	orders := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, _ := idenplane.ClaimsFromContext(r.Context())
		_ = json.NewEncoder(w).Encode(map[string]string{"user": claims.Subject})
	})

	mux := http.NewServeMux()
	mux.Handle("GET /orders", verifier.Middleware(idenplane.RequireScopes("orders:read")(orders)))
	mux.Handle("GET /admin", verifier.Middleware(idenplane.RequireRealmRoles("admin")(orders)))
	log.Fatal(http.ListenAndServe(":8080", mux))
}
```

A token is accepted when:

- it is a JWS signed with a key of the realm's JWKS (found through discovery), with an asymmetric algorithm (`RS256` is what Idenplane uses; `PS*`, `ES*` and `EdDSA` are accepted too, `none` and `HS*` never);
- `iss` is the issuer exactly, and `aud` contains one of the audiences given with `WithAudience`;
- `exp` (required) has not passed and `nbf` has, with 30 seconds of clock skew (`WithLeeway`);
- the `typ` claim is `Bearer`: ID tokens, logout tokens and admin tokens are signed with the same key and are refused;
- a certificate-bound token (`cnf.x5t#S256`, RFC 8705) comes with the TLS client certificate it is bound to. `Middleware` uses the request's peer certificate; with `Verify`, pass `idenplane.WithClientCertificate(cert)`.

An audience is required: `NewVerifier` fails without `WithAudience` unless you pass `WithoutAudienceCheck()`, because without the check any token the realm issued to any of its clients would be accepted. Use the API's resource identifier for tokens requested with `resource`. For tokens issued without `resource` or an audience mapper, use the calling client's ID. See [Protecting an API](https://docs.idenplane.com/guides/protecting-an-api).

The realm's keys are cached for 10 minutes (`WithJWKSCacheTTL`). A token signed with a key the cache does not know (the realm rotated its keys) makes the verifier fetch the JWKS again, at most once every 30 seconds (`WithJWKSRefreshInterval`), so forged tokens cannot make it flood the server.

### Responses

| Situation | Status | `WWW-Authenticate` |
|---|---|---|
| No `Authorization: Bearer` header | `401` | `Bearer` |
| Token refused (signature, issuer, audience, expired, not an access token) | `401` | `Bearer error="invalid_token", error_description="..."` |
| Malformed header | `400` | `Bearer error="invalid_request", ...` |
| `RequireScopes`: a scope is missing | `403` | `Bearer error="insufficient_scope", scope="..."` |
| `RequireRealmRoles` / `RequireClientRoles`: a role is missing | `403` | none |
| The realm's keys (or the introspection endpoint) cannot be reached | `503` | none |

The body is JSON: `{"error": "...", "error_description": "..."}`.

### DPoP-bound access tokens

Enable [RFC 9449](https://www.rfc-editor.org/rfc/rfc9449.html) with
`WithDPoP(DPoPConfig{})`. The middleware accepts
`Authorization: DPoP <access_token>` with a single `DPoP` proof header.

```go
verifier, err := idenplane.NewVerifier(ctx, "https://auth.example.com/realms/my-realm",
	idenplane.WithAudience("orders-api"),
	idenplane.WithDPoP(idenplane.DPoPConfig{}),
)
if err != nil {
	log.Fatal(err)
}
```

Without the middleware, pass `WithDPoPProof(method, absoluteURL, proofs...)` to
`Verify` or `Introspect` for a DPoP presentation. The URL must match the
client-facing scheme, host and escaped path. Query strings and fragments are
ignored. If a trusted reverse proxy changes the URL, set
`DPoPConfig.RequestURL` to reconstruct the public URL from trusted information.

The verifier accepts `ES256`, `ES384`, `EdDSA` (Ed25519 keys), `RS256` and
`PS256` proofs. It checks the access-token hash and the token's `cnf.jkt`
binding. Each request needs a fresh proof within 60 seconds of the verifier's
clock by default (`DPoPConfig.MaxAge`). The default replay cache is in memory.
For multiple replicas, set `DPoPConfig.ReplayCache` to a shared
`DPoPReplayCache` that claims the key thumbprint and proof ID atomically
until the given expiry.

DPoP failures return a `WWW-Authenticate: DPoP` challenge with
`invalid_token` or `invalid_dpop_proof`. Unbound Bearer tokens still work.
Bound tokens require a verified proof and are refused by `Verify` without
`WithDPoPProof` and when presented as Bearer.

### Verifying without the middleware

With `ctx`, `verifier`, and the supplied access `token` in scope, use this inside your function. Import `errors` and `log`. The role helpers use the claims enabled by the `roles` scope.

```go
claims, err := verifier.Verify(ctx, token)
var e *idenplane.Error
switch {
case err == nil:
	log.Println("subject:", claims.Subject)
	// claims.Scopes(), claims.HasScope("orders:read"),
	// claims.RealmRoles(), claims.HasRealmRole("admin"),
	// claims.ClientRoles("billing"), claims.HasClientRole("billing", "viewer"),
	// claims.Raw["custom_claim"]
case errors.As(err, &e) && e.Code == idenplane.ErrCodeTokenExpired:
	// expired: the client should refresh it
case errors.As(err, &e) && e.Code == idenplane.ErrCodeInvalidToken:
	// refused
default:
	// the realm's keys could not be fetched
}
```

### Introspection

`WithIntrospection(clientID, clientSecret)` lets the verifier ask the realm's introspection endpoint (RFC 7662), as a confidential client, about tokens that are not JWTs. With `WithIntrospectionAlways()` it also introspects every JWT after checking it locally, so a token that was revoked, or whose session ended, is refused before it expires; that costs one request to Idenplane per call. The server answers `active: true` only to the client a token was issued to or a client named in its `aud`. `Verifier.Introspect(ctx, token)` does one introspection on demand.

### Options

| Option | Default |
|---|---|
| `WithAudience(aud...)` | required |
| `WithoutAudienceCheck()` | off |
| `WithAlgorithms(alg...)` | `RS256 RS384 RS512 PS256 PS384 PS512 ES256 ES384 ES512 EdDSA` |
| `WithLeeway(d)` | 30 s |
| `WithJWKSCacheTTL(d)` | 10 min |
| `WithJWKSRefreshInterval(d)` | 30 s |
| `WithHeaderType(typ)` | off (Idenplane's header `typ` is `JWT`; use `at+jwt` for RFC 9068 tokens from elsewhere) |
| `WithIntrospection(id, secret)` | off |
| `WithIntrospectionAlways()` | off |
| `WithDPoP(config)` | off |
| `WithVerifierHTTPClient(c)` | 30 s timeout |
| `WithAllowInsecureHTTP()` | off (`http://` is allowed for loopback hosts only) |

---

## Auth

Use a scoped admin API key for `Users`, `Roles` and `Groups` calls. Set `Config.AdminAPIKey` to send it in `x-admin-api-key`. The server's `ADMIN_API_KEY` also works in that header. For an interactive admin session, set `Config.AdminToken` to the admin console session JWT. When the server requires [admin MFA](https://docs.idenplane.com/security/admin-mfa), the admin must enroll and complete the second factor to use the Admin API. The SDK sends it as a Bearer token when no API key is configured. Public OIDC discovery needs neither credential.

---

## User CRUD

Paste this inside the admin quickstart's `main`, after it creates `user`.

```go
// Get
account, err := client.Users.Get(ctx, user.ID)
if err != nil {
	log.Fatal(err)
}
fmt.Println(account.Username)

// List with filters and pagination (Page is 1-based, Limit defaults to 20).
users, total, err := client.Users.List(ctx, idenplane.ListUsersParams{
	Search: "sdk-demo",
	Page:   1,
	Limit:  25,
})
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d users on this page, %d matching users total\n", len(users), total)

// Update
newEmail := "new@example.com"
if err := client.Users.Update(ctx, user.ID, idenplane.UpdateUserRequest{Email: &newEmail}); err != nil {
	log.Fatal(err)
}

// Reset password
if err := client.Users.ResetPassword(ctx, user.ID, "S3cret!2026", false); err != nil {
	log.Fatal(err)
}

// Delete
if err := client.Users.Delete(ctx, user.ID); err != nil {
	log.Fatal(err)
}
```

The SDK sends pagination as `first` and `max`. The server ignores the `temporary` argument to `ResetPassword`.

`Create` follows the admin API's `201` + `Location` header response with a `GET` to populate the full record, unless the `POST` body already carried one.

### Custom user attributes

Define each attribute in the realm first. For example, once the realm defines `team`, call `client.Users.SetAttributes(ctx, user.ID, map[string]string{"team": "Support"})` after creating the user. Omitted attributes keep their values.

Both `SetAttributes` and `client.Users.GetAttributes(ctx, user.ID)` return `([]idenplane.UserAttribute, error)`. Each record includes the definition ID, name, display name, type and string value.

---

## Role CRUD

Realm roles are addressed by **name**, not by ID:

For role assignment, see the [realm role mapping request](https://docs.idenplane.com/guides/authorization#assigning-roles-to-users). Paste this CRUD example inside the admin quickstart's `main`.

```go
role, err := client.Roles.Create(ctx, idenplane.CreateRoleRequest{
	Name:        "billing-admin",
	Description: "Can manage billing settings",
})
if err != nil {
	log.Fatal(err)
}

role, err = client.Roles.Get(ctx, role.Name)
if err != nil {
	log.Fatal(err)
}

roles, err := client.Roles.List(ctx)
if err != nil {
	log.Fatal(err)
}
fmt.Println("realm roles:", len(roles))

desc := "Updated description"
role, err = client.Roles.Update(ctx, role.Name, idenplane.UpdateRoleRequest{
	Description: &desc,
})
if err != nil {
	log.Fatal(err)
}

if err := client.Roles.Delete(ctx, role.Name); err != nil {
	log.Fatal(err)
}
```

---

## Group CRUD

Groups are addressed by ID and support nesting via `ParentID`:

Paste this inside the admin quickstart's `main`.

```go
parent, err := client.Groups.Create(ctx, idenplane.CreateGroupRequest{Name: "engineering"})
if err != nil {
	log.Fatal(err)
}

child, err := client.Groups.Create(ctx, idenplane.CreateGroupRequest{
	Name:     "platform-team",
	ParentID: parent.ID,
})
if err != nil {
	log.Fatal(err)
}

group, err := client.Groups.Get(ctx, child.ID)
if err != nil {
	log.Fatal(err)
}

groups, err := client.Groups.List(ctx)
if err != nil {
	log.Fatal(err)
}
fmt.Println("groups:", len(groups))

newName := "platform-infra"
group, err = client.Groups.Update(ctx, group.ID, idenplane.UpdateGroupRequest{Name: &newName})
if err != nil {
	log.Fatal(err)
}

if err := client.Groups.Delete(ctx, group.ID); err != nil {
	log.Fatal(err)
}
```

---

## Discovery

Paste this inside the admin quickstart's `main`. Discovery is public.

```go
discovery := idenplane.NewDiscoveryClient(idenplane.Config{
	ServerURL: "http://localhost:3000",
	Realm:     "my-realm",
	ClientID:  "my-app",
})

oidc, err := discovery.Get(ctx) // cached for Config.DiscoveryTTL (default 1 hour)
if err != nil {
	log.Fatal(err)
}
fmt.Println(oidc.TokenEndpoint)

oidc, err = discovery.Refresh(ctx) // force a refetch, bypassing the cache
if err != nil {
	log.Fatal(err)
}
fmt.Println(oidc.TokenEndpoint)
```

---

## Errors

All SDK errors are `*idenplane.Error`, carrying a stable `Code` (`idenplane.ErrCodeUserNotFound`, `ErrCodeRoleNotFound`, `ErrCodeGroupNotFound`, `ErrCodeServerError`, `ErrCodeNetworkError`, ...):

Add `"errors"` to the admin quickstart's imports, then paste this inside `main`.

```go
account, err := client.Users.Get(ctx, "missing-id")
if err == nil {
	fmt.Println(account.Username)
	return
}
var idenplaneErr *idenplane.Error
if errors.As(err, &idenplaneErr) && idenplaneErr.Code == idenplane.ErrCodeUserNotFound {
	log.Println("user not found")
	return
}

if idenplane.IsRetryable(err) {
	log.Printf("retryable request: %v", err)
	return
}
log.Fatal(err)
```

`IsRetryable` returns `false` when the call failed because of your own context: `context.Canceled`, or the deadline of the `ctx` you passed. Retrying with that context would fail again. A timeout of the HTTP client itself (`http.Client.Timeout`) is still retryable.

---

## Development

```bash
git clone https://github.com/idenplane/idenplane.git
cd idenplane/packages/idenplane-go
go build ./...
go vet ./...
go test ./...
```

---

## License

MIT. See [LICENSE](./LICENSE).
