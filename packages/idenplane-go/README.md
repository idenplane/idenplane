<p align="center">
  <img src="https://idenplane.com/logo.svg" alt="Idenplane" width="60" />
</p>

<h2 align="center">idenplane-go</h2>

<p align="center">
  <strong>Official server-side Go SDK for <a href="https://idenplane.com">Idenplane</a></strong><br />
  <sub>Access-token verification and <code>net/http</code> middleware for Go APIs, OIDC discovery, and admin management (users, roles, groups) against the Idenplane realm-management API.</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/go-1.24%2B-00ADD8" alt="Go 1.24+" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT" />
</p>

---

## Install

```bash
go get github.com/idenplane/idenplane/packages/idenplane-go@latest
```

Versions follow the server releases: `@v0.15.0` is the SDK released with Idenplane 0.15.0.

Requires Go 1.24 or newer. One dependency: [go-jose](https://github.com/go-jose/go-jose) v4 (no dependencies of its own), used by the token verifier.

---

## Quick start

```go
package main

import (
	"context"
	"fmt"
	"log"

	idenplane "github.com/idenplane/idenplane/packages/idenplane-go"
)

func main() {
	client := idenplane.NewClient(idenplane.Config{
		ServerURL:  "https://auth.example.com",
		Realm:      "my-realm",
		ClientID:   "my-app",
		AdminToken: "eyJ...", // service-account token with the realm-management role
	})

	ctx := context.Background()

	user, err := client.Users.Create(ctx, idenplane.CreateUserRequest{
		Username: "alice",
		Email:    "alice@example.com",
		Enabled:  true,
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("created user", user.ID)
}
```

`NewClientWithDefaults(serverURL, realm, clientID)` is a shorthand for the common case where you don't need to override `Scopes`, `HTTPClient`, `DiscoveryTTL`, or `HTTPTimeout`.

`ServerURL` must be `https://` unless the host is a loopback address (`localhost`, `127.0.0.1`, `::1`) or `Config.AllowInsecureHTTP` is explicitly set — plaintext HTTP would otherwise send `AdminToken` over the wire unencrypted.

---

## Protecting an API with access tokens

`idenplane.NewVerifier` validates the access tokens an Idenplane realm issues, so a Go API can accept them on its routes. `Verifier.Middleware` is `net/http` middleware that puts the token's claims in the request context.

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
		idenplane.IssuerURL("https://auth.example.com", "my-realm"),
		idenplane.WithAudience("my-spa"), // client ID(s) whose access tokens this API accepts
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

An audience is required: `NewVerifier` fails without `WithAudience` unless you pass `WithoutAudienceCheck()`, because without the check any token the realm issued to any of its clients would be accepted. An Idenplane access token's `aud` is the `client_id` of the client that requested it, plus any resource indicators (RFC 8707) it asked for.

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
	return err
}
mux.Handle("GET /orders",
	verifier.Middleware(idenplane.RequireScopes("orders:read")(ordersHandler)))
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

```go
claims, err := verifier.Verify(ctx, token)
var e *idenplane.Error
switch {
case err == nil:
	// claims.Subject, claims.Scopes(), claims.HasScope("orders:read"),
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

Every admin-API call (`Users`, `Roles`, `Groups`) is authenticated with `Config.AdminToken`, sent as `Authorization: Bearer <token>`. Typically this is obtained via the OAuth 2.0 client-credentials flow against a service account that holds the `realm-management` role. If `AdminToken` is empty, the `Authorization` header is simply omitted — useful for discovery-only usage.

---

## User CRUD

```go
// Get
user, err := client.Users.Get(ctx, "user-id-123")

// List with filters and pagination (page is 1-based, limit defaults to 20;
// sent as the admin API's first/max)
users, total, err := client.Users.List(ctx, idenplane.ListUsersParams{
	Search: "alice",
	Page:   1,
	Limit:  25,
})

// Update (returns error only; fetch again with Get if you need the updated record)
newEmail := "new@example.com"
err = client.Users.Update(ctx, "user-id-123", idenplane.UpdateUserRequest{
	Email: &newEmail,
})

// Reset password
err = client.Users.ResetPassword(ctx, "user-id-123", "S3cret!", true /* temporary */)

// Delete
err = client.Users.Delete(ctx, "user-id-123")
```

`Create` follows the admin API's `201` + `Location` header response with a `GET` to populate the full record, unless the `POST` body already carried one.

---

## Role CRUD

Realm roles are addressed by **name**, not by ID:

```go
role, err := client.Roles.Create(ctx, idenplane.CreateRoleRequest{
	Name:        "billing-admin",
	Description: "Can manage billing settings",
})

role, err = client.Roles.Get(ctx, "billing-admin")

roles, err := client.Roles.List(ctx)

desc := "Updated description"
role, err = client.Roles.Update(ctx, "billing-admin", idenplane.UpdateRoleRequest{
	Description: &desc,
})

err = client.Roles.Delete(ctx, "billing-admin")
```

---

## Group CRUD

Groups are addressed by ID and support nesting via `ParentID`:

```go
parent, err := client.Groups.Create(ctx, idenplane.CreateGroupRequest{Name: "engineering"})

child, err := client.Groups.Create(ctx, idenplane.CreateGroupRequest{
	Name:     "platform-team",
	ParentID: parent.ID,
})

group, err := client.Groups.Get(ctx, child.ID)

groups, err := client.Groups.List(ctx)

newName := "platform-infra"
group, err = client.Groups.Update(ctx, child.ID, idenplane.UpdateGroupRequest{Name: &newName})

err = client.Groups.Delete(ctx, child.ID)
```

---

## Discovery

```go
discovery := idenplane.NewDiscoveryClient(idenplane.Config{
	ServerURL: "https://auth.example.com",
	Realm:     "my-realm",
	ClientID:  "my-app",
})

oidc, err := discovery.Get(ctx) // cached for Config.DiscoveryTTL (default 1 hour)
fmt.Println(oidc.TokenEndpoint)

oidc, err = discovery.Refresh(ctx) // force a refetch, bypassing the cache
```

---

## Errors

All SDK errors are `*idenplane.Error`, carrying a stable `Code` (`idenplane.ErrCodeUserNotFound`, `ErrCodeRoleNotFound`, `ErrCodeGroupNotFound`, `ErrCodeServerError`, `ErrCodeNetworkError`, ...):

```go
user, err := client.Users.Get(ctx, "missing-id")
var idenplaneErr *idenplane.Error
if errors.As(err, &idenplaneErr) && idenplaneErr.Code == idenplane.ErrCodeUserNotFound {
	// handle not-found
}

if idenplane.IsRetryable(err) {
	// network error or 5xx — safe to retry
}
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
