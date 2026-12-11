package idenplane

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// AccessTokenType is the "typ" claim of every access token Idenplane issues.
//
// The realm signs ID tokens ("typ": "ID"), logout tokens and, in the master
// realm, admin tokens with the same key as access tokens, so a valid signature
// alone does not make a JWT an access token (RFC 8725 §3.11). The verifier
// accepts a JWT only when this claim says it is one.
const AccessTokenType = "Bearer"

// Defaults of the token verifier.
const (
	// DefaultLeeway is the clock skew allowed when checking exp, nbf and iat.
	DefaultLeeway = 30 * time.Second
	// DefaultJWKSCacheTTL is how long the realm's signing keys are cached
	// before they are fetched again.
	DefaultJWKSCacheTTL = 10 * time.Minute
	// DefaultJWKSRefreshInterval is the shortest time between two JWKS
	// fetches caused by tokens that name an unknown key ID, so a stream of
	// forged tokens cannot make the verifier hammer the server.
	DefaultJWKSRefreshInterval = 30 * time.Second
)

// maxJWKSBody caps the JWKS, discovery and introspection responses read.
const maxJWKSBody = 1 << 20

// DefaultAlgorithms are the JWS algorithms a Verifier accepts unless
// WithAlgorithms narrows them. Idenplane signs with RS256 by default, and with
// ES256 or EdDSA (Ed25519) where a realm or client chooses them. Only asymmetric
// algorithms are supported: "none" and the HMAC family (HS256, ...) are never
// accepted, whatever the token header says, because a verifier that accepts
// them can be handed a token "signed" with the public key.
var DefaultAlgorithms = []string{
	"RS256", "RS384", "RS512",
	"PS256", "PS384", "PS512",
	"ES256", "ES384", "ES512",
	"EdDSA",
}

// IssuerURL returns the issuer of a realm: "{serverURL}/realms/{realm}".
func IssuerURL(serverURL, realm string) string {
	return strings.TrimRight(serverURL, "/") + "/realms/" + url.PathEscape(realm)
}

// VerifierOption configures a Verifier.
type VerifierOption func(*verifierOptions)

type verifierOptions struct {
	audiences           []string
	skipAudience        bool
	algorithms          []string
	leeway              time.Duration
	httpClient          *http.Client
	jwksTTL             time.Duration
	jwksRefreshInterval time.Duration
	headerType          string
	allowInsecureHTTP   bool
	introspectionID     string
	introspectionSecret string
	introspectAlways    bool
	dpop                *DPoPConfig
}

// WithAudience sets the audience, or audiences, this API accepts. A token is
// accepted only when its "aud" contains one of them.
//
// An Idenplane access token's "aud" is the client_id of the client that
// requested it (for example your SPA's client ID), plus any resource
// indicators (RFC 8707) it asked for. List the client IDs or resource
// identifiers whose tokens this API should honour.
//
// An audience is required: NewVerifier fails without one unless
// WithoutAudienceCheck is given. Without the check, any access token the realm
// issued to any client would be accepted.
func WithAudience(audiences ...string) VerifierOption {
	return func(o *verifierOptions) { o.audiences = append(o.audiences, audiences...) }
}

// WithoutAudienceCheck accepts tokens whatever their "aud". Use it only when
// every client of the realm may call this API.
func WithoutAudienceCheck() VerifierOption {
	return func(o *verifierOptions) { o.skipAudience = true }
}

// WithAlgorithms limits the JWS algorithms accepted (default:
// DefaultAlgorithms). Each must be one of DefaultAlgorithms; NewVerifier
// refuses anything else, such as "none" or "HS256".
func WithAlgorithms(algorithms ...string) VerifierOption {
	return func(o *verifierOptions) { o.algorithms = append([]string(nil), algorithms...) }
}

// WithLeeway sets the clock skew allowed when checking exp, nbf and iat
// (default: DefaultLeeway).
func WithLeeway(leeway time.Duration) VerifierOption {
	return func(o *verifierOptions) { o.leeway = leeway }
}

// WithVerifierHTTPClient sets the HTTP client used for discovery, the JWKS and
// introspection (default: a client with DefaultHTTPTimeout).
func WithVerifierHTTPClient(client *http.Client) VerifierOption {
	return func(o *verifierOptions) { o.httpClient = client }
}

// WithJWKSCacheTTL sets how long fetched signing keys are used before they are
// fetched again (default: DefaultJWKSCacheTTL).
func WithJWKSCacheTTL(ttl time.Duration) VerifierOption {
	return func(o *verifierOptions) { o.jwksTTL = ttl }
}

// WithJWKSRefreshInterval sets the shortest time between two JWKS fetches
// caused by a token naming an unknown key (default:
// DefaultJWKSRefreshInterval).
func WithJWKSRefreshInterval(interval time.Duration) VerifierOption {
	return func(o *verifierOptions) { o.jwksRefreshInterval = interval }
}

// WithHeaderType requires the JOSE header "typ" to be this value, compared
// without regard to case and an "application/" prefix (RFC 8725 §3.11), for
// example "at+jwt" (RFC 9068) if the tokens you accept carry it. Idenplane
// marks access tokens with the "typ": "Bearer" claim, which is always checked,
// and sets the header "typ" to "JWT", so this is off by default.
func WithHeaderType(typ string) VerifierOption {
	return func(o *verifierOptions) { o.headerType = typ }
}

// WithAllowInsecureHTTP permits an "http://" issuer on a non-loopback host.
// Loopback hosts are always allowed over HTTP for local development.
func WithAllowInsecureHTTP() VerifierOption {
	return func(o *verifierOptions) { o.allowInsecureHTTP = true }
}

// WithIntrospection enables token introspection (RFC 7662) at the realm's
// introspection endpoint, authenticated as the given confidential client
// (client_secret_basic). A token that is not a JWT (an opaque token) is then
// introspected instead of being refused. The server answers "active": true
// only to the client the token was issued to or a client named in its "aud".
func WithIntrospection(clientID, clientSecret string) VerifierOption {
	return func(o *verifierOptions) {
		o.introspectionID = clientID
		o.introspectionSecret = clientSecret
	}
}

// WithIntrospectionAlways also introspects JWTs after they verify locally, so
// a token that was revoked, or whose session ended, is refused before it
// expires. It costs one request to the server per call. Requires
// WithIntrospection.
func WithIntrospectionAlways() VerifierOption {
	return func(o *verifierOptions) { o.introspectAlways = true }
}

// VerifyOption configures a single Verify call.
type VerifyOption func(*verifyOptions)

type verifyOptions struct {
	certificate *x509.Certificate
	dpop        *dpopPresentation
}

// WithClientCertificate passes the client certificate the request was made
// with (mutual TLS). A certificate-bound token (RFC 8705, "cnf.x5t#S256") is
// accepted only with the certificate it is bound to; without one it is
// refused. Verifier.Middleware passes the TLS peer certificate itself.
func WithClientCertificate(cert *x509.Certificate) VerifyOption {
	return func(o *verifyOptions) { o.certificate = cert }
}

// Verifier validates Idenplane access tokens for a resource server (an API).
// It is safe for concurrent use; create one per issuer and share it.
//
// A token is accepted when it is a JWS signed with a key of the realm's JWKS,
// with an allowed asymmetric algorithm, issued by the realm ("iss"), meant
// for this API ("aud"), not expired ("exp", required) or not yet valid
// ("nbf"), and marked as an access token ("typ": "Bearer"). A
// certificate-bound token also needs the certificate it is bound to.
type Verifier struct {
	issuer                string
	jwksURI               string
	introspectionEndpoint string
	opts                  verifierOptions
	algorithms            []jose.SignatureAlgorithm
	now                   func() time.Time

	fetchMu sync.Mutex // serialises JWKS fetches

	mu          sync.RWMutex
	keys        []jose.JSONWebKey
	fetchedAt   time.Time
	lastAttempt time.Time
}

// NewVerifier creates a Verifier for the realm with the given issuer, for
// example "https://auth.example.com/realms/my-realm" (see IssuerURL). It
// fetches the realm's discovery document, checks that it names this issuer,
// and fetches the signing keys, so a wrong issuer or an unreachable server is
// reported here rather than on the first request.
func NewVerifier(ctx context.Context, issuerURL string, opts ...VerifierOption) (*Verifier, error) {
	o := verifierOptions{
		leeway:              DefaultLeeway,
		jwksTTL:             DefaultJWKSCacheTTL,
		jwksRefreshInterval: DefaultJWKSRefreshInterval,
	}
	for _, opt := range opts {
		opt(&o)
	}
	issuer := strings.TrimRight(issuerURL, "/")
	if issuer == "" {
		return nil, ErrInvalidConfig("issuer URL is required")
	}
	if err := validateServerURLScheme(issuer, o.allowInsecureHTTP); err != nil {
		return nil, err
	}
	if !o.skipAudience {
		if len(o.audiences) == 0 {
			return nil, ErrInvalidConfig("an audience is required: pass WithAudience with the client ID (or IDs) whose access tokens this API accepts, or WithoutAudienceCheck")
		}
		for _, a := range o.audiences {
			if a == "" {
				return nil, ErrInvalidConfig("audience must not be empty")
			}
		}
	}
	if o.leeway < 0 {
		return nil, ErrInvalidConfig("leeway must not be negative")
	}
	if o.introspectAlways && o.introspectionID == "" {
		return nil, ErrInvalidConfig("WithIntrospectionAlways requires WithIntrospection")
	}
	algs, err := allowedAlgorithms(o.algorithms)
	if err != nil {
		return nil, err
	}
	if o.httpClient == nil {
		o.httpClient = &http.Client{Timeout: DefaultHTTPTimeout}
	}
	if o.dpop != nil {
		if o.dpop.MaxAge < 0 {
			return nil, ErrInvalidConfig("DPoP MaxAge must not be negative")
		}
		if o.dpop.MaxAge == 0 {
			o.dpop.MaxAge = defaultDPoPMaxAge
		}
		if o.dpop.ReplayCache == nil {
			o.dpop.ReplayCache = &MemoryDPoPReplayCache{}
		}
	}

	v := &Verifier{issuer: issuer, opts: o, algorithms: algs, now: time.Now}
	if err := v.discover(ctx); err != nil {
		return nil, err
	}
	if err := v.fetchKeys(ctx); err != nil {
		return nil, err
	}
	return v, nil
}

// Issuer returns the issuer tokens must name in "iss".
func (v *Verifier) Issuer() string { return v.issuer }

func allowedAlgorithms(names []string) ([]jose.SignatureAlgorithm, error) {
	if len(names) == 0 {
		names = DefaultAlgorithms
	}
	out := make([]jose.SignatureAlgorithm, 0, len(names))
	for _, n := range names {
		supported := false
		for _, d := range DefaultAlgorithms {
			if n == d {
				supported = true
				break
			}
		}
		if !supported {
			return nil, ErrInvalidConfig(fmt.Sprintf("algorithm %q is not allowed: use asymmetric algorithms only (%s)", n, strings.Join(DefaultAlgorithms, ", ")))
		}
		out = append(out, jose.SignatureAlgorithm(n))
	}
	return out, nil
}

func (v *Verifier) discover(ctx context.Context) error {
	var doc OpenIDConfiguration
	if err := v.getJSON(ctx, v.issuer+"/.well-known/openid-configuration", &doc); err != nil {
		return discoveryError(ctx, err)
	}
	if doc.Issuer != v.issuer {
		return ErrDiscoveryFailed(fmt.Sprintf("discovery document names issuer %q, expected %q", doc.Issuer, v.issuer))
	}
	if doc.JwksURI == "" {
		return ErrDiscoveryFailed("discovery document has no jwks_uri")
	}
	if err := validateServerURLScheme(doc.JwksURI, v.opts.allowInsecureHTTP); err != nil {
		return ErrDiscoveryFailed("jwks_uri: " + err.Error())
	}
	v.jwksURI = doc.JwksURI
	if v.opts.introspectionID != "" {
		if doc.IntrospectionEndpoint == "" {
			return ErrDiscoveryFailed("introspection is enabled but the discovery document has no introspection_endpoint")
		}
		if err := validateServerURLScheme(doc.IntrospectionEndpoint, v.opts.allowInsecureHTTP); err != nil {
			return ErrDiscoveryFailed("introspection_endpoint: " + err.Error())
		}
		v.introspectionEndpoint = doc.IntrospectionEndpoint
	}
	return nil
}

func discoveryError(ctx context.Context, err error) error {
	var e *Error
	if errors.As(err, &e) && e.Code == ErrCodeNetworkError {
		return err
	}
	if ctx.Err() != nil {
		return requestError(ctx, "discovery fetch failed", err)
	}
	return ErrDiscoveryFailed(err.Error())
}

// getJSON fetches url and decodes its JSON body into out.
func (v *Verifier) getJSON(ctx context.Context, rawURL string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return ErrNetworkError("build request", err)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := v.opts.httpClient.Do(req)
	if err != nil {
		return requestError(ctx, "GET "+rawURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("GET %s: server returned status %d", rawURL, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxJWKSBody))
	if err != nil {
		return requestError(ctx, "read "+rawURL, err)
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("GET %s: invalid JSON: %w", rawURL, err)
	}
	return nil
}

// fetchKeys fetches the JWKS and replaces the cached keys. Keys that are not
// public signature keys of a supported type are left out.
func (v *Verifier) fetchKeys(ctx context.Context) error {
	v.mu.Lock()
	v.lastAttempt = v.now()
	v.mu.Unlock()

	var set struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if err := v.getJSON(ctx, v.jwksURI, &set); err != nil {
		var e *Error
		if errors.As(err, &e) {
			return err
		}
		return ErrServerError("JWKS: " + err.Error())
	}
	keys := make([]jose.JSONWebKey, 0, len(set.Keys))
	for _, raw := range set.Keys {
		var k jose.JSONWebKey
		if err := k.UnmarshalJSON(raw); err != nil {
			continue // a key type this library does not know: not one of ours
		}
		if !k.Valid() || !k.IsPublic() || (k.Use != "" && k.Use != "sig") {
			continue
		}
		switch k.Key.(type) {
		case *rsa.PublicKey, *ecdsa.PublicKey, ed25519.PublicKey:
			keys = append(keys, k)
		}
	}
	v.mu.Lock()
	v.keys = keys
	v.fetchedAt = v.now()
	v.mu.Unlock()
	return nil
}

// refresh fetches the JWKS again unless that was tried less than
// JWKSRefreshInterval ago. It reports whether it fetched.
func (v *Verifier) refresh(ctx context.Context) (bool, error) {
	v.fetchMu.Lock()
	defer v.fetchMu.Unlock()
	v.mu.RLock()
	recent := v.now().Sub(v.lastAttempt) < v.opts.jwksRefreshInterval
	v.mu.RUnlock()
	if recent {
		return false, nil
	}
	return true, v.fetchKeys(ctx)
}

// key returns the key that verifies a token with this key ID and algorithm.
func (v *Verifier) key(ctx context.Context, kid string, alg jose.SignatureAlgorithm) (*jose.JSONWebKey, error) {
	v.mu.RLock()
	stale := v.now().Sub(v.fetchedAt) >= v.opts.jwksTTL
	v.mu.RUnlock()
	var staleErr error
	if stale {
		// On failure the keys already cached are still used.
		_, staleErr = v.refresh(ctx)
	}
	if k, err := v.findKey(kid, alg); k != nil || err != nil {
		return k, err
	}
	if staleErr != nil {
		// The key may be one the realm added since: the keys could not be
		// checked, which is not the token's fault.
		return nil, staleErr
	}
	// An unknown key: the realm may have rotated its keys since the last fetch.
	fetched, err := v.refresh(ctx)
	if err != nil {
		return nil, err
	}
	if fetched {
		if k, err := v.findKey(kid, alg); k != nil || err != nil {
			return k, err
		}
	}
	return nil, ErrInvalidToken("no signing key of the realm matches the token")
}

// findKey returns the cached key for kid, or nil when there is none. A key
// whose type or "alg" does not fit the token's algorithm is an error.
func (v *Verifier) findKey(kid string, alg jose.SignatureAlgorithm) (*jose.JSONWebKey, error) {
	v.mu.RLock()
	defer v.mu.RUnlock()
	var match *jose.JSONWebKey
	for i := range v.keys {
		k := &v.keys[i]
		if kid != "" {
			if k.KeyID == kid {
				match = k
				break
			}
			continue
		}
		// No kid: usable only when exactly one key fits the algorithm.
		if keyFitsAlgorithm(k, alg) {
			if match != nil {
				return nil, ErrInvalidToken("token has no kid and the realm has several keys")
			}
			match = k
		}
	}
	if match == nil {
		return nil, nil
	}
	if !keyFitsAlgorithm(match, alg) {
		return nil, ErrInvalidToken("the signing key does not fit the token's algorithm")
	}
	copied := *match
	return &copied, nil
}

func keyFitsAlgorithm(k *jose.JSONWebKey, alg jose.SignatureAlgorithm) bool {
	if k.Algorithm != "" && k.Algorithm != string(alg) {
		return false
	}
	switch pub := k.Key.(type) {
	case *rsa.PublicKey:
		return strings.HasPrefix(string(alg), "RS") || strings.HasPrefix(string(alg), "PS")
	case *ecdsa.PublicKey:
		switch alg {
		case jose.ES256:
			return pub.Curve == elliptic.P256()
		case jose.ES384:
			return pub.Curve == elliptic.P384()
		case jose.ES512:
			return pub.Curve == elliptic.P521()
		}
		return false
	case ed25519.PublicKey:
		return alg == jose.EdDSA
	}
	return false
}

// tokenPayload is the part of a token's claims the verifier reads besides
// the registered ones (jwt.Claims).
type tokenPayload struct {
	Type              string              `json:"typ"`
	AuthorizedParty   string              `json:"azp"`
	Scope             string              `json:"scope"`
	SessionID         string              `json:"sid"`
	PreferredUsername string              `json:"preferred_username"`
	Email             string              `json:"email"`
	Name              string              `json:"name"`
	ClientID          string              `json:"client_id"`
	RealmAccess       RoleList            `json:"realm_access"`
	ResourceAccess    map[string]RoleList `json:"resource_access"`
	Cnf               struct {
		X5tS256 string `json:"x5t#S256"`
	} `json:"cnf"`
}

// Verify validates an access token and returns its claims. Errors are
// *Error: ErrCodeTokenExpired for an expired token, ErrCodeInvalidToken for
// any other token that is not accepted, and a network or server error when
// the realm's keys, introspection endpoint or replay cache could not be
// reached. A DPoP-bound token requires WithDPoPProof.
func (v *Verifier) Verify(ctx context.Context, token string, opts ...VerifyOption) (*Claims, error) {
	var vo verifyOptions
	for _, opt := range opts {
		opt(&vo)
	}
	claims, err := v.verify(ctx, token, vo)
	if err != nil {
		return nil, err
	}
	if err := v.checkDPoP(ctx, claims, token, vo.dpop); err != nil {
		return nil, err
	}
	return claims, nil
}

func (v *Verifier) verify(ctx context.Context, token string, vo verifyOptions) (*Claims, error) {
	if token == "" {
		return nil, ErrInvalidToken("token is empty")
	}
	if strings.Count(token, ".") != 2 {
		// Not a JWS in compact form: an opaque token, if anything.
		if v.introspectionEndpoint == "" {
			return nil, ErrInvalidToken("token is not a JWT")
		}
		return v.introspect(ctx, token, vo)
	}

	tok, err := jwt.ParseSigned(token, v.algorithms)
	if err != nil {
		// Malformed, or signed with an algorithm that is not allowed
		// ("none", HS256, ...).
		return nil, ErrInvalidToken("token is malformed or uses an algorithm that is not allowed")
	}
	if len(tok.Headers) != 1 {
		return nil, ErrInvalidToken("token must have exactly one signature")
	}
	header := tok.Headers[0]
	if v.opts.headerType != "" && !sameMediaType(headerString(header, "typ"), v.opts.headerType) {
		return nil, ErrInvalidToken("token header typ is not " + v.opts.headerType)
	}
	if _, crit := header.ExtraHeaders["crit"]; crit {
		return nil, ErrInvalidToken("token has critical header parameters this verifier does not understand")
	}
	key, err := v.key(ctx, header.KeyID, jose.SignatureAlgorithm(header.Algorithm))
	if err != nil {
		return nil, err
	}

	var registered jwt.Claims
	var payload tokenPayload
	raw := map[string]any{}
	if err := tok.Claims(key.Key, &registered, &payload, &raw); err != nil {
		return nil, ErrInvalidToken("token signature is invalid")
	}
	if err := v.checkClaims(&registered, true); err != nil {
		return nil, err
	}
	if payload.Type != AccessTokenType {
		return nil, ErrInvalidToken(fmt.Sprintf("not an access token (typ %q)", payload.Type))
	}
	if err := checkCertificateBinding(payload.Cnf.X5tS256, vo.certificate); err != nil {
		return nil, err
	}
	if v.opts.introspectAlways {
		introspected, err := v.introspect(ctx, token, vo)
		if err != nil {
			return nil, err
		}
		jkt, bound := dpopBinding(raw)
		if reported, hasBinding := dpopBinding(introspected.Raw); reported != jkt || hasBinding != bound {
			return nil, &dpopTokenError{"invalid_token", "The access token has inconsistent DPoP bindings"}
		}
	}
	return newClaims(&registered, &payload, raw), nil
}

// checkClaims checks iss, aud, exp, nbf and iat. A JWT must have iss, sub and
// exp; an introspection answer may leave them out.
func (v *Verifier) checkClaims(c *jwt.Claims, isJWT bool) error {
	if isJWT && (c.Issuer == "" || c.Subject == "" || c.Expiry == nil) {
		return ErrInvalidToken("token must have iss, sub and exp")
	}
	if c.Issuer != "" && c.Issuer != v.issuer {
		return ErrInvalidToken("token was issued by another issuer")
	}
	if !v.opts.skipAudience && !containsAny(c.Audience, v.opts.audiences) {
		return ErrInvalidToken("token is not meant for this audience")
	}
	err := c.ValidateWithLeeway(jwt.Expected{Time: v.now()}, v.opts.leeway)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, jwt.ErrExpired):
		return &Error{Code: ErrCodeTokenExpired, Message: "access token has expired"}
	case errors.Is(err, jwt.ErrNotValidYet):
		return ErrInvalidToken("token is not valid yet (nbf)")
	case errors.Is(err, jwt.ErrIssuedInTheFuture):
		return ErrInvalidToken("token was issued in the future (iat)")
	default:
		return ErrInvalidToken(err.Error())
	}
}

func containsAny(have []string, want []string) bool {
	for _, h := range have {
		for _, w := range want {
			if h == w {
				return true
			}
		}
	}
	return false
}

func headerString(h jose.Header, name string) string {
	s, _ := h.ExtraHeaders[jose.HeaderKey(name)].(string)
	return s
}

// sameMediaType compares two "typ" values as RFC 7515 §4.1.9 says: without
// regard to case, and with "application/" optional.
func sameMediaType(a, b string) bool {
	norm := func(s string) string {
		s = strings.ToLower(s)
		return strings.TrimPrefix(s, "application/")
	}
	return norm(a) == norm(b)
}

// checkCertificateBinding enforces RFC 8705 §3: a token bound to a client
// certificate is accepted only with that certificate.
func checkCertificateBinding(x5t string, cert *x509.Certificate) error {
	if x5t == "" {
		return nil
	}
	if cert == nil {
		return ErrInvalidToken("certificate-bound token presented without a client certificate")
	}
	sum := sha256.Sum256(cert.Raw)
	got := base64.RawURLEncoding.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(got), []byte(x5t)) != 1 {
		return ErrInvalidToken("token is bound to another client certificate")
	}
	return nil
}

// Introspect asks the realm's introspection endpoint (RFC 7662) about a token
// and returns its claims when it is an active access token. It needs
// WithIntrospection. Use it to check that a token was not revoked; Verify
// does so for every token with WithIntrospectionAlways.
func (v *Verifier) Introspect(ctx context.Context, token string, opts ...VerifyOption) (*Claims, error) {
	if v.introspectionEndpoint == "" {
		return nil, ErrInvalidConfig("introspection is not enabled: use WithIntrospection")
	}
	var vo verifyOptions
	for _, opt := range opts {
		opt(&vo)
	}
	claims, err := v.introspect(ctx, token, vo)
	if err != nil {
		return nil, err
	}
	if err := v.checkDPoP(ctx, claims, token, vo.dpop); err != nil {
		return nil, err
	}
	return claims, nil
}

func (v *Verifier) introspect(ctx context.Context, token string, vo verifyOptions) (*Claims, error) {
	form := url.Values{"token": {token}, "token_type_hint": {"access_token"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, v.introspectionEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, ErrNetworkError("build request", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	// RFC 6749 §2.3.1: client_secret_basic form-encodes both parts.
	req.SetBasicAuth(url.QueryEscape(v.opts.introspectionID), url.QueryEscape(v.opts.introspectionSecret))
	resp, err := v.opts.httpClient.Do(req)
	if err != nil {
		return nil, requestError(ctx, "introspection request failed", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxJWKSBody))
	if err != nil {
		return nil, requestError(ctx, "read introspection response", err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, ErrServerError(fmt.Sprintf("introspection endpoint returned status %d", resp.StatusCode))
	}
	var status struct {
		Active    bool   `json:"active"`
		TokenType string `json:"token_type"`
	}
	var registered jwt.Claims
	var payload tokenPayload
	raw := map[string]any{}
	for _, out := range []any{&status, &registered, &payload, &raw} {
		if err := json.Unmarshal(body, out); err != nil {
			return nil, ErrServerError("introspection response is not valid JSON: " + err.Error())
		}
	}
	if !status.Active {
		return nil, ErrInvalidToken("token is not active")
	}
	// Only an access token: a refresh token introspects as active too.
	switch strings.ToLower(status.TokenType) {
	case "dpop":
		if jkt, _ := dpopBinding(raw); jkt == "" {
			return nil, &dpopTokenError{"invalid_token", "The access token is missing a valid DPoP binding"}
		}
	case "", "bearer", "access_token":
	default:
		return nil, ErrInvalidToken(fmt.Sprintf("not an access token (token_type %q)", status.TokenType))
	}
	if payload.Type != "" && payload.Type != AccessTokenType {
		return nil, ErrInvalidToken(fmt.Sprintf("not an access token (typ %q)", payload.Type))
	}
	if err := v.checkClaims(&registered, false); err != nil {
		return nil, err
	}
	if err := checkCertificateBinding(payload.Cnf.X5tS256, vo.certificate); err != nil {
		return nil, err
	}
	if payload.AuthorizedParty == "" {
		payload.AuthorizedParty = payload.ClientID
	}
	delete(raw, "active")
	return newClaims(&registered, &payload, raw), nil
}
