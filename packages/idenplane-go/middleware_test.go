package idenplane

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func serve(h http.Handler, authorization ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/orders", nil)
	for _, a := range authorization {
		req.Header.Add("Authorization", a)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func errorBody(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body is not JSON: %q", rec.Body.String())
	}
	return body["error"]
}

func TestMiddleware(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)

	var seen *Claims
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, _ = ClaimsFromContext(r.Context())
		w.WriteHeader(http.StatusNoContent)
	})
	h := v.Middleware(ok)
	valid := sign(t, s, nil, idp.claims(nil))

	t.Run("valid token", func(t *testing.T) {
		rec := serve(h, "Bearer "+valid)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		if seen == nil || seen.Subject != "user-1" {
			t.Fatalf("claims not in context: %+v", seen)
		}
		if rec := serve(h, "bearer "+valid); rec.Code != http.StatusNoContent {
			t.Fatalf("lower-case scheme: %d", rec.Code)
		}
	})

	t.Run("no token", func(t *testing.T) {
		for _, auth := range [][]string{nil, {"Basic dXNlcjpwYXNz"}} {
			rec := serve(h, auth...)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("status %d", rec.Code)
			}
			// RFC 6750 §3.1: no error code when no credentials were sent.
			if got := rec.Header().Get("WWW-Authenticate"); got != "Bearer" {
				t.Fatalf("WWW-Authenticate %q", got)
			}
		}
	})

	t.Run("invalid token", func(t *testing.T) {
		for _, tok := range []string{
			sign(t, s, nil, idp.claims(map[string]any{"aud": "other"})),
			sign(t, newRSASigner(t, "k1"), nil, idp.claims(nil)),
			"not-a-jwt",
		} {
			rec := serve(h, "Bearer "+tok)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("status %d", rec.Code)
			}
			if got := rec.Header().Get("WWW-Authenticate"); !strings.HasPrefix(got, `Bearer error="invalid_token"`) {
				t.Fatalf("WWW-Authenticate %q", got)
			}
			if errorBody(t, rec) != "invalid_token" {
				t.Fatal("body error")
			}
		}
	})

	t.Run("expired token", func(t *testing.T) {
		rec := serve(h, "Bearer "+sign(t, s, nil, idp.claims(map[string]any{"exp": time.Now().Unix() - 600})))
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Header().Get("WWW-Authenticate"), "expired") {
			t.Fatalf("status %d, %q", rec.Code, rec.Header().Get("WWW-Authenticate"))
		}
	})

	t.Run("malformed header", func(t *testing.T) {
		for _, auth := range [][]string{{"Bearer "}, {"Bearer a b"}, {"Bearer " + valid, "Bearer " + valid}} {
			rec := serve(h, auth...)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("%q: status %d", auth, rec.Code)
			}
			if got := rec.Header().Get("WWW-Authenticate"); !strings.HasPrefix(got, `Bearer error="invalid_request"`) {
				t.Fatalf("WWW-Authenticate %q", got)
			}
		}
	})

	t.Run("keys unreachable", func(t *testing.T) {
		broken := idp.verifier(t)
		broken.jwksURI = "http://127.0.0.1:1/certs"
		broken.now = func() time.Time { return time.Now().Add(time.Hour) }
		rec := serve(broken.Middleware(ok), "Bearer "+sign(t, newRSASigner(t, "unknown"), nil, idp.claims(nil)))
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("status %d", rec.Code)
		}
	})
}

func TestMiddlewarePassesTheTLSClientCertificate(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)
	cert := selfSignedCert(t)
	tok := sign(t, s, nil, idp.claims(map[string]any{"cnf": map[string]any{"x5t#S256": thumbprint(cert)}}))
	h := v.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))

	if rec := serve(h, "Bearer "+tok); rec.Code != http.StatusUnauthorized {
		t.Fatalf("without a certificate: %d", rec.Code)
	}
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	req.TLS = &tls.ConnectionState{PeerCertificates: []*x509.Certificate{cert}}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("with the bound certificate: %d %s", rec.Code, rec.Body)
	}
}

func TestRequireScopesAndRoles(t *testing.T) {
	idp := newTestIdP(t)
	s := newRSASigner(t, "k1")
	idp.publish(s)
	v := idp.verifier(t)
	tok := sign(t, s, nil, idp.claims(nil)) // orders:read, realm user+admin, billing viewer
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })

	cases := []struct {
		name   string
		mw     func(http.Handler) http.Handler
		status int
	}{
		{"scope granted", RequireScopes("orders:read"), http.StatusNoContent},
		{"scope missing", RequireScopes("orders:read", "orders:write"), http.StatusForbidden},
		{"realm role held", RequireRealmRoles("admin"), http.StatusNoContent},
		{"realm role missing", RequireRealmRoles("root"), http.StatusForbidden},
		{"client role held", RequireClientRoles("billing", "viewer"), http.StatusNoContent},
		{"client role missing", RequireClientRoles("billing", "editor"), http.StatusForbidden},
		{"client role of another client", RequireClientRoles("shop", "viewer"), http.StatusForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := serve(v.Middleware(tc.mw(ok)), "Bearer "+tok)
			if rec.Code != tc.status {
				t.Fatalf("status %d, want %d", rec.Code, tc.status)
			}
		})
	}

	rec := serve(v.Middleware(RequireScopes("orders:write")(ok)), "Bearer "+tok)
	if got := rec.Header().Get("WWW-Authenticate"); !strings.Contains(got, `error="insufficient_scope"`) || !strings.Contains(got, `scope="orders:write"`) {
		t.Fatalf("WWW-Authenticate %q", got)
	}
	if errorBody(t, rec) != "insufficient_scope" {
		t.Fatal("body error")
	}

	// Without Verifier.Middleware in front there are no claims: 401.
	if rec := serve(RequireScopes("orders:read")(ok), "Bearer "+tok); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no claims: %d", rec.Code)
	}
	if _, found := ClaimsFromContext(context.Background()); found {
		t.Fatal("empty context has claims")
	}
}
