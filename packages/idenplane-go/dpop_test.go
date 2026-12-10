package idenplane

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
)

const dpopTestURL = "https://api.example.com/orders/%2Fone"

func dpopTestKey(t *testing.T) (signer, jose.JSONWebKey, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jwk := jose.JSONWebKey{Key: &key.PublicKey}
	thumbprint, err := jwk.Thumbprint(crypto.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	return signer{alg: jose.ES256, key: key}, jwk, base64.RawURLEncoding.EncodeToString(thumbprint)
}

func dpopTestClaims(token, id string, issued time.Time) map[string]any {
	hash := sha256.Sum256([]byte(token))
	return map[string]any{
		"htm": "GET", "htu": dpopTestURL, "jti": id, "iat": issued.Unix(),
		"ath": base64.RawURLEncoding.EncodeToString(hash[:]),
	}
}

func TestDPoPMiddleware(t *testing.T) {
	idp := newTestIdP(t)
	issuer := newRSASigner(t, "issuer")
	idp.publish(issuer)
	v := idp.verifier(t, WithDPoP(DPoPConfig{}))
	key, jwk, jkt := dpopTestKey(t)
	other, otherJWK, _ := dpopTestKey(t)
	bound := sign(t, issuer, nil, idp.claims(map[string]any{"cnf": map[string]any{"jkt": jkt}}))
	unbound := sign(t, issuer, nil, idp.claims(nil))
	headers := map[string]any{"typ": "dpop+jwt", "jwk": jwk}
	handler := v.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if claims, ok := ClaimsFromContext(r.Context()); !ok || claims.Subject != "user-1" {
			t.Error("missing verified claims")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	send := func(t *testing.T, scheme, token string, proofs ...string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, dpopTestURL+"?limit=1", nil)
		if scheme != "" {
			req.Header.Set("Authorization", scheme+" "+token)
		}
		for _, proof := range proofs {
			req.Header.Add("DPoP", proof)
		}
		resp := httptest.NewRecorder()
		handler.ServeHTTP(resp, req)
		return resp
	}

	now := time.Now()
	validClaims := dpopTestClaims(bound, "valid", now)
	validClaims["htu"] = "https://API.example.com:443/ord%65rs/%2fone?other=2#part"
	proof := sign(t, key, headers, validClaims)
	if resp := send(t, "dPoP", bound, proof); resp.Code != http.StatusNoContent {
		t.Fatalf("valid proof: %d %s", resp.Code, resp.Body)
	}
	checkChallenge := func(t *testing.T, resp *httptest.ResponseRecorder, code string) {
		t.Helper()
		challenge := resp.Header().Get("WWW-Authenticate")
		if resp.Code != http.StatusUnauthorized || !strings.HasPrefix(challenge, `DPoP error="`+code+`"`) ||
			!strings.Contains(challenge, `algs="ES256 `) {
			t.Fatalf("status %d, challenge %q, body %s", resp.Code, challenge, resp.Body)
		}
	}
	checkChallenge(t, send(t, "DPoP", bound, proof), "invalid_dpop_proof")
	checkChallenge(t, send(t, "Bearer", bound, proof), "invalid_token")
	checkChallenge(t, send(t, "DPoP", unbound), "invalid_token")
	checkChallenge(t, send(t, "DPoP", bound), "invalid_dpop_proof")
	checkChallenge(t, send(t, "DPoP", bound, proof, proof), "invalid_dpop_proof")

	if resp := send(t, "Bearer", unbound); resp.Code != http.StatusNoContent {
		t.Fatalf("ordinary Bearer: %d %s", resp.Code, resp.Body)
	}
	if resp := send(t, "", ""); resp.Code != http.StatusUnauthorized ||
		!strings.HasPrefix(resp.Header().Get("WWW-Authenticate"), `Bearer, DPoP algs="`) {
		t.Fatalf("missing credentials: %d %v", resp.Code, resp.Header())
	}
	wantCode(t, verifyErr(v, bound), ErrCodeInvalidToken)
	wantCode(t, verifyErr(idp.verifier(t), bound), ErrCodeInvalidToken)

	for _, tc := range []struct {
		name, claim string
		value       any
	}{
		{"wrong method", "htm", "POST"},
		{"wrong method case", "htm", "get"},
		{"wrong origin", "htu", "https://other.example.com/orders/%2Fone"},
		{"wrong escaped path", "htu", "https://api.example.com/orders//one"},
		{"expired proof", "iat", now.Add(-2 * time.Minute).Unix()},
		{"future proof", "iat", now.Add(2 * time.Minute).Unix()},
		{"wrong iat type", "iat", "1"},
		{"wrong token hash", "ath", "wrong"},
		{"empty proof ID", "jti", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			payload := dpopTestClaims(bound, tc.name, now)
			payload[tc.claim] = tc.value
			checkChallenge(t, send(t, "DPoP", bound, sign(t, key, headers, payload)), "invalid_dpop_proof")
		})
	}

	payload := dpopTestClaims(bound, "other key", now)
	checkChallenge(t, send(t, "DPoP", bound, sign(t, other, map[string]any{"typ": "dpop+jwt", "jwk": otherJWK}, payload)), "invalid_token")
	checkChallenge(t, send(t, "DPoP", bound, sign(t, other, headers, payload)), "invalid_dpop_proof")
	checkChallenge(t, send(t, "DPoP", bound, sign(t, key, map[string]any{"typ": "JWT", "jwk": jwk}, payload)), "invalid_dpop_proof")
	checkChallenge(t, send(t, "DPoP", bound, sign(t, key, map[string]any{
		"typ": "dpop+jwt", "jwk": jose.JSONWebKey{Key: key.key},
	}, payload)), "invalid_dpop_proof")
	symmetric := signer{alg: jose.HS256, key: []byte(strings.Repeat("x", 32))}
	checkChallenge(t, send(t, "DPoP", bound, sign(t, symmetric, headers, payload)), "invalid_dpop_proof")

	req := httptest.NewRequest(http.MethodGet, dpopTestURL, nil)
	req.Header.Set("Authorization", "DPoP "+bound)
	req.Header.Set("DPoP", sign(t, key, headers, dpopTestClaims(bound, "wrong scope", now)))
	resp := httptest.NewRecorder()
	v.Middleware(RequireScopes("orders:write")(handler)).ServeHTTP(resp, req)
	if resp.Code != http.StatusForbidden || !strings.HasPrefix(resp.Header().Get("WWW-Authenticate"), `DPoP error="insufficient_scope"`) {
		t.Fatalf("missing scope: %d %v", resp.Code, resp.Header())
	}
}

func verifyErr(v *Verifier, token string) error {
	_, err := v.Verify(context.Background(), token)
	return err
}

func TestDPoPIntrospectionAndSharedCache(t *testing.T) {
	ctx := context.Background()
	idp := newTestIdP(t)
	issuer := newRSASigner(t, "issuer")
	idp.publish(issuer)
	key, jwk, jkt := dpopTestKey(t)
	cnf := map[string]any{"jkt": jkt}
	idp.introspection = func(_ map[string]string, _, _ string) (int, any) {
		return http.StatusOK, idp.claims(map[string]any{"active": true, "token_type": "DPoP", "cnf": cnf})
	}
	cache := &recordingDPoPCache{}
	opts := []VerifierOption{WithDPoP(DPoPConfig{ReplayCache: cache}), WithIntrospection("api", "secret"), WithIntrospectionAlways()}
	v := idp.verifier(t, opts...)
	replica := idp.verifier(t, opts...)
	if _, err := v.Introspect(ctx, "opaque"); err == nil {
		t.Fatal("Introspect accepted a bound token without proof")
	}
	wantCode(t, verifyErr(v, "opaque"), ErrCodeInvalidToken)

	issued := time.Now().Truncate(time.Second).Add(30 * time.Second)
	tokens := []string{"opaque", sign(t, issuer, nil, idp.claims(map[string]any{"cnf": cnf}))}
	for _, token := range tokens {
		proof := sign(t, key, map[string]any{"typ": "dpop+jwt", "jwk": jwk}, dpopTestClaims(token, token[:6], issued))
		option := WithDPoPProof(http.MethodGet, dpopTestURL, proof)
		if claims, err := v.Verify(ctx, token, option); err != nil || claims.Subject != "user-1" {
			t.Fatalf("valid proof: claims=%v, error=%v", claims, err)
		}
		if want := issued.Add(defaultDPoPMaxAge); !cache.deadline.Equal(want) {
			t.Fatalf("cache expiration %v, want %v", cache.deadline, want)
		}
		if _, err := replica.Verify(ctx, token, option); err == nil || !strings.Contains(err.Error(), "already been used") {
			t.Fatalf("shared replay protection: %v", err)
		}
	}
}

type recordingDPoPCache struct {
	memory   MemoryDPoPReplayCache
	deadline time.Time
}

func (c *recordingDPoPCache) Claim(ctx context.Context, thumbprint, jti string, until time.Time) (bool, error) {
	c.deadline = until
	return c.memory.Claim(ctx, thumbprint, jti, until)
}

func TestDPoPMemoryCacheClaimsAtomically(t *testing.T) {
	var cache MemoryDPoPReplayCache
	var accepted atomic.Int32
	var wg sync.WaitGroup
	ctx := context.Background()
	until := time.Now().Add(time.Minute)
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			claimed, err := cache.Claim(ctx, "key", "id", until)
			if err != nil {
				t.Error(err)
			}
			if claimed {
				accepted.Add(1)
			}
		}()
	}
	wg.Wait()
	if got := accepted.Load(); got != 1 {
		t.Errorf("accepted %d claims, want 1", got)
	}
	if ok, err := cache.Claim(ctx, "other-key", "id", until); !ok || err != nil {
		t.Fatalf("proof IDs should be scoped to the key: %t %v", ok, err)
	}
}

type unavailableDPoPCache struct{}

func (unavailableDPoPCache) Claim(context.Context, string, string, time.Time) (bool, error) {
	return false, errors.New("cache offline")
}

func TestDPoPCacheFailureReturnsServiceUnavailable(t *testing.T) {
	idp := newTestIdP(t)
	issuer := newRSASigner(t, "issuer")
	idp.publish(issuer)
	key, jwk, jkt := dpopTestKey(t)
	v := idp.verifier(t, WithDPoP(DPoPConfig{
		ReplayCache: unavailableDPoPCache{},
		RequestURL:  func(r *http.Request) string { return "https://api.example.com" + r.URL.EscapedPath() },
	}))
	token := sign(t, issuer, nil, idp.claims(map[string]any{"cnf": map[string]any{"jkt": jkt}}))
	proof := sign(t, key, map[string]any{"typ": "dpop+jwt", "jwk": jwk}, dpopTestClaims(token, "proof", time.Now()))
	req := httptest.NewRequest(http.MethodGet, "http://internal/orders/%2Fone", nil)
	req.Header.Set("Authorization", "DPoP "+token)
	req.Header.Set("DPoP", proof)
	resp := httptest.NewRecorder()
	v.Middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("authorized without a replay check")
	})).ServeHTTP(resp, req)
	if resp.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d, body %s", resp.Code, resp.Body)
	}
}
