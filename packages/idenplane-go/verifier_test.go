package idenplane

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
)

const testAudience = "my-spa"

// testIdP is a fake realm: discovery, JWKS and introspection on an
// httptest server, with keys generated for the test (no network).
type testIdP struct {
	t      *testing.T
	server *httptest.Server
	issuer string

	mu            sync.Mutex
	keys          []jose.JSONWebKey // published (public) keys
	jwksFetches   atomic.Int32
	introspection func(form map[string]string, user, pass string) (int, any)
}

func newTestIdP(t *testing.T) *testIdP {
	t.Helper()
	idp := &testIdP{t: t}
	mux := http.NewServeMux()
	mux.HandleFunc("/realms/test/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"issuer":                 idp.issuer,
			"jwks_uri":               idp.issuer + "/protocol/openid-connect/certs",
			"introspection_endpoint": idp.issuer + "/protocol/openid-connect/token/introspect",
			"token_endpoint":         idp.issuer + "/protocol/openid-connect/token",
		})
	})
	mux.HandleFunc("/realms/test/protocol/openid-connect/certs", func(w http.ResponseWriter, r *http.Request) {
		idp.jwksFetches.Add(1)
		idp.mu.Lock()
		set := jose.JSONWebKeySet{Keys: append([]jose.JSONWebKey(nil), idp.keys...)}
		idp.mu.Unlock()
		_ = json.NewEncoder(w).Encode(set)
	})
	mux.HandleFunc("/realms/test/protocol/openid-connect/token/introspect", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		form := map[string]string{}
		for k := range r.PostForm {
			form[k] = r.PostForm.Get(k)
		}
		user, pass, _ := r.BasicAuth()
		idp.mu.Lock()
		handler := idp.introspection
		idp.mu.Unlock()
		status, body := http.StatusOK, any(map[string]any{"active": false})
		if handler != nil {
			status, body = handler(form, user, pass)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
	})
	idp.server = httptest.NewServer(mux)
	t.Cleanup(idp.server.Close)
	idp.issuer = idp.server.URL + "/realms/test"
	return idp
}

// signer is a private key the test signs tokens with.
type signer struct {
	kid string
	alg jose.SignatureAlgorithm
	key any
}

func (idp *testIdP) publish(s signer) {
	pub := jose.JSONWebKey{KeyID: s.kid, Algorithm: string(s.alg), Use: "sig"}
	switch k := s.key.(type) {
	case *rsa.PrivateKey:
		pub.Key = &k.PublicKey
	case *ecdsa.PrivateKey:
		pub.Key = &k.PublicKey
	case ed25519.PrivateKey:
		pub.Key = k.Public()
	}
	idp.mu.Lock()
	idp.keys = append(idp.keys, pub)
	idp.mu.Unlock()
}

func newRSASigner(t *testing.T, kid string) signer {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return signer{kid: kid, alg: jose.RS256, key: k}
}

func sign(t *testing.T, s signer, header map[string]any, claims map[string]any) string {
	t.Helper()
	opts := (&jose.SignerOptions{}).WithType("JWT")
	if s.kid != "" {
		opts = opts.WithHeader("kid", s.kid)
	}
	for k, v := range header {
		opts = opts.WithHeader(jose.HeaderKey(k), v)
	}
	sig, err := jose.NewSigner(jose.SigningKey{Algorithm: s.alg, Key: s.key}, opts)
	if err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(claims)
	obj, err := sig.Sign(payload)
	if err != nil {
		t.Fatal(err)
	}
	out, err := obj.CompactSerialize()
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func (idp *testIdP) claims(overrides map[string]any) map[string]any {
	now := time.Now().Unix()
	c := map[string]any{
		"iss":   idp.issuer,
		"sub":   "user-1",
		"aud":   testAudience,
		"exp":   now + 300,
		"iat":   now,
		"jti":   "jti-1",
		"typ":   "Bearer",
		"azp":   testAudience,
		"scope": "openid profile orders:read",
		"realm_access": map[string]any{
			"roles": []string{"user", "admin"},
		},
		"resource_access": map[string]any{
			"billing": map[string]any{"roles": []string{"viewer"}},
		},
		"preferred_username": "alice",
	}
	for k, v := range overrides {
		if v == nil {
			delete(c, k)
		} else {
			c[k] = v
		}
	}
	return c
}

func (idp *testIdP) verifier(t *testing.T, opts ...VerifierOption) *Verifier {
	t.Helper()
	opts = append([]VerifierOption{WithAudience(testAudience)}, opts...)
	v, err := NewVerifier(context.Background(), idp.issuer, opts...)
	if err != nil {
		t.Fatalf("NewVerifier: %v", err)
	}
	return v
}

func wantCode(t *testing.T, err error, code ErrorCode) {
	t.Helper()
	var e *Error
	if !errors.As(err, &e) {
		t.Fatalf("expected *Error with code %s, got %v", code, err)
	}
	if e.Code != code {
		t.Fatalf("expected code %s, got %s (%v)", code, e.Code, err)
	}
}

func TestVerifyAcceptsAValidToken(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)

	claims, err := v.Verify(context.Background(), sign(t, s, nil, idp.claims(nil)))
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if claims.Subject != "user-1" || claims.Issuer != idp.issuer || claims.PreferredUsername != "alice" {
		t.Fatalf("unexpected claims: %+v", claims)
	}
	if len(claims.Audience) != 1 || claims.Audience[0] != testAudience {
		t.Fatalf("audience: %v", claims.Audience)
	}
	if !claims.HasScope("orders:read") || claims.HasScope("orders:write") || !claims.HasAllScopes("openid", "profile") {
		t.Fatalf("scopes: %v", claims.Scopes())
	}
	if !claims.HasRealmRole("admin") || claims.HasRealmRole("root") || !claims.HasAllRealmRoles("user", "admin") {
		t.Fatalf("realm roles: %v", claims.RealmRoles())
	}
	if !claims.HasClientRole("billing", "viewer") || claims.HasClientRole("billing", "editor") || claims.HasClientRole("other", "viewer") {
		t.Fatalf("client roles: %v", claims.ResourceAccess)
	}
	if claims.Raw["preferred_username"] != "alice" {
		t.Fatalf("raw claims: %v", claims.Raw)
	}
	if claims.ExpiresAt.IsZero() || claims.IssuedAt.IsZero() {
		t.Fatal("times not set")
	}
}

func TestVerifyAcceptsAnAudienceArrayAndOtherAlgorithms(t *testing.T) {
	idp := newTestIdP(t)
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	es := signer{kid: "ec", alg: jose.ES256, key: ec}
	_, ed, _ := ed25519.GenerateKey(rand.Reader)
	eds := signer{kid: "ed", alg: jose.EdDSA, key: ed}
	rs, _ := rsa.GenerateKey(rand.Reader, 2048)
	ps := signer{kid: "ps", alg: jose.PS256, key: rs}
	for _, s := range []signer{es, eds, ps} {
		idp.publish(s)
	}
	v := idp.verifier(t, WithAudience("orders-api"))
	for _, s := range []signer{es, eds, ps} {
		tok := sign(t, s, nil, idp.claims(map[string]any{"aud": []string{"orders-api", "other"}}))
		if _, err := v.Verify(context.Background(), tok); err != nil {
			t.Fatalf("%s: %v", s.alg, err)
		}
	}
}

func TestVerifyRefusesWrongClaims(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)
	now := time.Now().Unix()

	cases := []struct {
		name   string
		claims map[string]any
		code   ErrorCode
	}{
		{"wrong issuer", map[string]any{"iss": "https://evil.example/realms/test"}, ErrCodeInvalidToken},
		{"issuer prefix", map[string]any{"iss": idp.issuer + "x"}, ErrCodeInvalidToken},
		{"wrong audience", map[string]any{"aud": "another-client"}, ErrCodeInvalidToken},
		{"no audience", map[string]any{"aud": nil}, ErrCodeInvalidToken},
		{"expired", map[string]any{"exp": now - 120}, ErrCodeTokenExpired},
		{"no exp", map[string]any{"exp": nil}, ErrCodeInvalidToken},
		{"no sub", map[string]any{"sub": nil}, ErrCodeInvalidToken},
		{"not yet valid", map[string]any{"nbf": now + 120}, ErrCodeInvalidToken},
		{"issued in the future", map[string]any{"iat": now + 120}, ErrCodeInvalidToken},
		{"an ID token", map[string]any{"typ": "ID"}, ErrCodeInvalidToken},
		{"no typ", map[string]any{"typ": nil}, ErrCodeInvalidToken},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := v.Verify(context.Background(), sign(t, s, nil, idp.claims(tc.claims)))
			wantCode(t, err, tc.code)
		})
	}
}

func TestVerifyAppliesLeeway(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	now := time.Now().Unix()
	expired := sign(t, s, nil, idp.claims(map[string]any{"exp": now - 10}))
	early := sign(t, s, nil, idp.claims(map[string]any{"nbf": now + 10}))

	for _, tok := range []string{expired, early} {
		if _, err := idp.verifier(t).Verify(context.Background(), tok); err != nil {
			t.Fatalf("within the default leeway: %v", err)
		}
	}
	strict := idp.verifier(t, WithLeeway(0))
	_, err := strict.Verify(context.Background(), expired)
	wantCode(t, err, ErrCodeTokenExpired)
	_, err = strict.Verify(context.Background(), early)
	wantCode(t, err, ErrCodeInvalidToken)
}

func TestVerifyRefusesABadSignature(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)

	// Signed by another key that claims the published kid.
	forger := newRSASigner(t, "k1")
	_, err := v.Verify(context.Background(), sign(t, forger, nil, idp.claims(nil)))
	wantCode(t, err, ErrCodeInvalidToken)

	// A payload changed after signing.
	parts := strings.Split(sign(t, s, nil, idp.claims(nil)), ".")
	other := strings.Split(sign(t, s, nil, idp.claims(map[string]any{"sub": "admin"})), ".")
	_, err = v.Verify(context.Background(), parts[0]+"."+other[1]+"."+parts[2])
	wantCode(t, err, ErrCodeInvalidToken)
}

func TestVerifyRefusesAlgorithmConfusion(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)
	payload, _ := json.Marshal(idp.claims(nil))
	b64 := base64.RawURLEncoding.EncodeToString

	// alg "none", no signature.
	none := b64([]byte(`{"alg":"none","kid":"k1","typ":"JWT"}`)) + "." + b64(payload) + "."
	_, err := v.Verify(context.Background(), none)
	wantCode(t, err, ErrCodeInvalidToken)

	// HS256 "signed" with the published RSA public key as the HMAC secret.
	pubDER, _ := x509.MarshalPKIXPublicKey(&s.key.(*rsa.PrivateKey).PublicKey)
	for _, secret := range [][]byte{pubDER, []byte(publicPEM(pubDER))} {
		input := b64([]byte(`{"alg":"HS256","kid":"k1","typ":"JWT"}`)) + "." + b64(payload)
		mac := hmac.New(sha256.New, secret)
		mac.Write([]byte(input))
		_, err = v.Verify(context.Background(), input+"."+b64(mac.Sum(nil)))
		wantCode(t, err, ErrCodeInvalidToken)
	}

	// An RSA key named by a token that says ES256.
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	_, err = v.Verify(context.Background(), sign(t, signer{kid: "k1", alg: jose.ES256, key: ec}, nil, idp.claims(nil)))
	wantCode(t, err, ErrCodeInvalidToken)
}

func publicPEM(der []byte) string {
	return "-----BEGIN PUBLIC KEY-----\n" + base64.StdEncoding.EncodeToString(der) + "\n-----END PUBLIC KEY-----\n"
}

func TestVerifyRefusesAlgorithmsOutsideTheAllowedList(t *testing.T) {
	idp := newTestIdP(t)
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	es := signer{kid: "ec", alg: jose.ES256, key: ec}
	idp.publish(es)
	v := idp.verifier(t, WithAlgorithms("RS256"))
	_, err := v.Verify(context.Background(), sign(t, es, nil, idp.claims(nil)))
	wantCode(t, err, ErrCodeInvalidToken)
}

func TestNewVerifierRefusesSymmetricAlgorithms(t *testing.T) {
	idp := newTestIdP(t)
	for _, alg := range []string{"none", "HS256", "HS512", "RS1"} {
		_, err := NewVerifier(context.Background(), idp.issuer, WithAudience("a"), WithAlgorithms(alg))
		wantCode(t, err, ErrCodeInvalidConfig)
	}
}

func TestNewVerifierRequiresAnAudience(t *testing.T) {
	idp := newTestIdP(t)
	_, err := NewVerifier(context.Background(), idp.issuer)
	wantCode(t, err, ErrCodeInvalidConfig)
	_, err = NewVerifier(context.Background(), idp.issuer, WithAudience(""))
	wantCode(t, err, ErrCodeInvalidConfig)

	s := newRSASigner(t, "k1")
	idp.publish(s)
	v, err := NewVerifier(context.Background(), idp.issuer, WithoutAudienceCheck())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v.Verify(context.Background(), sign(t, s, nil, idp.claims(map[string]any{"aud": "anyone"}))); err != nil {
		t.Fatalf("WithoutAudienceCheck: %v", err)
	}
}

func TestNewVerifierChecksTheDiscoveredIssuer(t *testing.T) {
	idp := newTestIdP(t)
	// The discovery document of /realms/test names /realms/test, not this.
	_, err := NewVerifier(context.Background(), idp.server.URL+"/realms/test/", WithAudience("a"))
	if err != nil {
		t.Fatalf("a trailing slash is trimmed: %v", err)
	}
	_, err = NewVerifier(context.Background(), idp.server.URL+"/realms/other", WithAudience("a"))
	if err == nil {
		t.Fatal("expected an error for a realm without discovery")
	}

	_, err = NewVerifier(context.Background(), "http://auth.example.com/realms/test", WithAudience("a"))
	wantCode(t, err, ErrCodeInvalidConfig)
}

func TestVerifyRefetchesTheJWKSForAnUnknownKid(t *testing.T) {
	idp := newTestIdP(t)
	old := newRSASigner(t, "old")
	idp.publish(old)
	v := idp.verifier(t)
	if got := idp.jwksFetches.Load(); got != 1 {
		t.Fatalf("expected 1 JWKS fetch at start, got %d", got)
	}
	clock := time.Now()
	v.now = func() time.Time { return clock }

	// The realm rotates its key after the verifier fetched the JWKS.
	rotated := newRSASigner(t, "new")
	idp.publish(rotated)
	clock = clock.Add(DefaultJWKSRefreshInterval)
	if _, err := v.Verify(context.Background(), sign(t, rotated, nil, idp.claims(nil))); err != nil {
		t.Fatalf("rotated key: %v", err)
	}
	if got := idp.jwksFetches.Load(); got != 2 {
		t.Fatalf("expected a refetch, got %d fetches", got)
	}

	// Unknown kids do not make it fetch again within the refresh interval.
	stranger := newRSASigner(t, "stranger")
	for i := 0; i < 5; i++ {
		_, err := v.Verify(context.Background(), sign(t, stranger, nil, idp.claims(nil)))
		wantCode(t, err, ErrCodeInvalidToken)
	}
	if got := idp.jwksFetches.Load(); got != 2 {
		t.Fatalf("expected the refetch to be rate-limited, got %d fetches", got)
	}

	// After the interval, one more fetch.
	clock = clock.Add(DefaultJWKSRefreshInterval)
	_, err := v.Verify(context.Background(), sign(t, stranger, nil, idp.claims(nil)))
	wantCode(t, err, ErrCodeInvalidToken)
	if got := idp.jwksFetches.Load(); got != 3 {
		t.Fatalf("expected one more fetch after the interval, got %d", got)
	}

	// Known keys are refetched when the cache expires.
	clock = clock.Add(DefaultJWKSCacheTTL)
	longLived := idp.claims(map[string]any{"exp": clock.Add(time.Hour).Unix()})
	if _, err := v.Verify(context.Background(), sign(t, old, nil, longLived)); err != nil {
		t.Fatal(err)
	}
	if got := idp.jwksFetches.Load(); got != 4 {
		t.Fatalf("expected a fetch after the cache TTL, got %d", got)
	}
}

func TestVerifyWithoutKid(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)
	noKid := signer{alg: s.alg, key: s.key}
	if _, err := v.Verify(context.Background(), sign(t, noKid, nil, idp.claims(nil))); err != nil {
		t.Fatalf("single key, no kid: %v", err)
	}
}

func TestVerifyChecksTheHeaderTypeWhenAsked(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t, WithHeaderType("at+jwt"))
	_, err := v.Verify(context.Background(), sign(t, s, nil, idp.claims(nil))) // typ JWT
	wantCode(t, err, ErrCodeInvalidToken)
	if _, err := v.Verify(context.Background(), sign(t, s, map[string]any{"typ": "application/AT+JWT"}, idp.claims(nil))); err != nil {
		t.Fatalf("at+jwt: %v", err)
	}
}

func TestVerifyRefusesGarbage(t *testing.T) {
	idp := newTestIdP(t)
	idp.publish(newRSASigner(t, "k1"))
	v := idp.verifier(t)
	for _, tok := range []string{"", "opaque-token", "a.b.c", "a.b", "...."} {
		_, err := v.Verify(context.Background(), tok)
		wantCode(t, err, ErrCodeInvalidToken)
	}
}

func selfSignedCert(t *testing.T) *x509.Certificate {
	t.Helper()
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "client"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &k.PublicKey, k)
	if err != nil {
		t.Fatal(err)
	}
	cert, _ := x509.ParseCertificate(der)
	return cert
}

func thumbprint(cert *x509.Certificate) string {
	sum := sha256.Sum256(cert.Raw)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func TestVerifyEnforcesCertificateBinding(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)
	cert := selfSignedCert(t)
	tok := sign(t, s, nil, idp.claims(map[string]any{"cnf": map[string]any{"x5t#S256": thumbprint(cert)}}))

	_, err := v.Verify(context.Background(), tok)
	wantCode(t, err, ErrCodeInvalidToken)
	_, err = v.Verify(context.Background(), tok, WithClientCertificate(selfSignedCert(t)))
	wantCode(t, err, ErrCodeInvalidToken)
	if _, err := v.Verify(context.Background(), tok, WithClientCertificate(cert)); err != nil {
		t.Fatalf("matching certificate: %v", err)
	}
}

func TestIntrospectionFallbackForOpaqueTokens(t *testing.T) {
	idp := newTestIdP(t)
	idp.publish(newRSASigner(t, "k1"))
	now := time.Now().Unix()
	idp.introspection = func(form map[string]string, user, pass string) (int, any) {
		if user != "my-api" || pass != "s3cret" {
			return http.StatusUnauthorized, map[string]any{"error": "invalid_client"}
		}
		switch form["token"] {
		case "opaque-ok":
			return http.StatusOK, map[string]any{
				"active": true, "sub": "user-1", "iss": idp.issuer, "aud": testAudience,
				"exp": now + 60, "scope": "orders:read", "client_id": testAudience,
			}
		case "opaque-refresh":
			return http.StatusOK, map[string]any{"active": true, "token_type": "refresh_token", "sub": "user-1", "exp": now + 60}
		case "opaque-other-aud":
			return http.StatusOK, map[string]any{"active": true, "sub": "user-1", "aud": "other", "exp": now + 60}
		case "opaque-expired":
			return http.StatusOK, map[string]any{"active": true, "sub": "user-1", "aud": testAudience, "exp": now - 600}
		}
		return http.StatusOK, map[string]any{"active": false}
	}

	// Without introspection, an opaque token is refused.
	_, err := idp.verifier(t).Verify(context.Background(), "opaque-ok")
	wantCode(t, err, ErrCodeInvalidToken)

	v := idp.verifier(t, WithIntrospection("my-api", "s3cret"))
	claims, err := v.Verify(context.Background(), "opaque-ok")
	if err != nil {
		t.Fatalf("active opaque token: %v", err)
	}
	if claims.Subject != "user-1" || !claims.HasScope("orders:read") || claims.AuthorizedParty != testAudience {
		t.Fatalf("claims: %+v", claims)
	}
	for tok, code := range map[string]ErrorCode{
		"opaque-inactive":  ErrCodeInvalidToken,
		"opaque-refresh":   ErrCodeInvalidToken,
		"opaque-other-aud": ErrCodeInvalidToken,
		"opaque-expired":   ErrCodeTokenExpired,
	} {
		_, err := v.Verify(context.Background(), tok)
		wantCode(t, err, code)
	}

	bad := idp.verifier(t, WithIntrospection("my-api", "wrong"))
	_, err = bad.Verify(context.Background(), "opaque-ok")
	wantCode(t, err, ErrCodeServerError)
}

func TestIntrospectionAlwaysRefusesRevokedJWTs(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	var active atomic.Bool
	active.Store(true)
	idp.introspection = func(form map[string]string, _, _ string) (int, any) {
		if form["token_type_hint"] != "access_token" {
			return http.StatusBadRequest, map[string]any{}
		}
		return http.StatusOK, map[string]any{"active": active.Load(), "sub": "user-1", "aud": testAudience}
	}
	_, err := NewVerifier(context.Background(), idp.issuer, WithAudience("a"), WithIntrospectionAlways())
	wantCode(t, err, ErrCodeInvalidConfig)

	v := idp.verifier(t, WithIntrospection("my-api", "s3cret"), WithIntrospectionAlways())
	tok := sign(t, s, nil, idp.claims(nil))
	if _, err := v.Verify(context.Background(), tok); err != nil {
		t.Fatalf("active: %v", err)
	}
	active.Store(false)
	_, err = v.Verify(context.Background(), tok)
	wantCode(t, err, ErrCodeInvalidToken)
}

func TestIssuerURL(t *testing.T) {
	if got := IssuerURL("https://auth.example.com/", "my realm"); got != "https://auth.example.com/realms/my%20realm" {
		t.Fatalf("IssuerURL: %s", got)
	}
}
