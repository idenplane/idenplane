package idenplane

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

type claimsContextKey struct{}

// ContextWithClaims returns a copy of ctx that carries the claims.
func ContextWithClaims(ctx context.Context, claims *Claims) context.Context {
	return context.WithValue(ctx, claimsContextKey{}, claims)
}

// ClaimsFromContext returns the claims Verifier.Middleware stored in the
// request context.
func ClaimsFromContext(ctx context.Context) (*Claims, bool) {
	c, ok := ctx.Value(claimsContextKey{}).(*Claims)
	return c, ok && c != nil
}

// Middleware is net/http middleware that accepts a request only with a valid
// access token in "Authorization: Bearer <token>" and stores its claims in
// the request context (see ClaimsFromContext).
//
// It answers as RFC 6750 §3 says: 401 with "WWW-Authenticate: Bearer" when
// the request has no token, 401 with error="invalid_token" when the token is
// not accepted, and 400 with error="invalid_request" for a malformed
// Authorization header. When the realm's keys cannot be fetched it answers
// 503. When the request came over mutual TLS, the client certificate is used
// for certificate-bound tokens (RFC 8705).
//
// Combine it with RequireScopes, RequireRealmRoles and RequireClientRoles:
//
//	api := v.Middleware(idenplane.RequireScopes("orders:read")(ordersHandler))
func (v *Verifier) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, problem := bearerToken(r)
		switch problem {
		case "":
		case "missing":
			writeBearerError(w, http.StatusUnauthorized, "", "", "")
			return
		default:
			writeBearerError(w, http.StatusBadRequest, "invalid_request", problem, "")
			return
		}

		var opts []VerifyOption
		if cert := peerCertificate(r); cert != nil {
			opts = append(opts, WithClientCertificate(cert))
		}
		claims, err := v.Verify(r.Context(), token, opts...)
		if err != nil {
			writeVerifyError(w, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(ContextWithClaims(r.Context(), claims)))
	})
}

func peerCertificate(r *http.Request) *x509.Certificate {
	if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
		return nil
	}
	return r.TLS.PeerCertificates[0]
}

// bearerToken extracts the token of an "Authorization: Bearer" header. The
// problem is "missing" when there is no bearer credential at all, and a
// description when the header is malformed.
func bearerToken(r *http.Request) (string, string) {
	values := r.Header.Values("Authorization")
	if len(values) == 0 {
		return "", "missing"
	}
	if len(values) > 1 {
		return "", "more than one Authorization header"
	}
	scheme, token, _ := strings.Cut(values[0], " ")
	if !strings.EqualFold(scheme, "Bearer") {
		// Another scheme (Basic, ...): no bearer token was presented.
		return "", "missing"
	}
	token = strings.TrimLeft(token, " ")
	if token == "" || !isB64Token(token) {
		return "", "malformed bearer token"
	}
	return token, ""
}

// isB64Token reports whether s matches RFC 6750's b64token:
// 1*( ALPHA / DIGIT / "-" / "." / "_" / "~" / "+" / "/" ) *"=".
func isB64Token(s string) bool {
	body := strings.TrimRight(s, "=")
	if body == "" {
		return false
	}
	for _, c := range body {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		case c == '-', c == '.', c == '_', c == '~', c == '+', c == '/':
		default:
			return false
		}
	}
	return true
}

func writeVerifyError(w http.ResponseWriter, err error) {
	var e *Error
	if errors.As(err, &e) {
		switch e.Code {
		case ErrCodeTokenExpired:
			writeBearerError(w, http.StatusUnauthorized, "invalid_token", "The access token expired", "")
			return
		case ErrCodeInvalidToken:
			writeBearerError(w, http.StatusUnauthorized, "invalid_token", "The access token is invalid", "")
			return
		}
	}
	// The realm's keys or its introspection endpoint could not be reached:
	// not the client's fault.
	writeJSONError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "The access token could not be checked")
}

// writeBearerError answers with a WWW-Authenticate: Bearer challenge
// (RFC 6750 §3) and a JSON body.
func writeBearerError(w http.ResponseWriter, status int, code, description, scope string) {
	challenge := "Bearer"
	var params []string
	if code != "" {
		params = append(params, `error="`+code+`"`)
	}
	if description != "" {
		params = append(params, `error_description="`+description+`"`)
	}
	if scope != "" {
		params = append(params, `scope="`+scope+`"`)
	}
	if len(params) > 0 {
		challenge += " " + strings.Join(params, ", ")
	}
	w.Header().Set("WWW-Authenticate", challenge)
	if code == "" {
		code, description = "unauthorized", "An access token is required"
	}
	writeJSONError(w, status, code, description)
}

func writeJSONError(w http.ResponseWriter, status int, code, description string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code, "error_description": description})
}

// RequireScopes is middleware for routes behind Verifier.Middleware: it
// answers 403 with error="insufficient_scope" (RFC 6750 §3.1) unless the
// token was granted every one of scopes, and 401 when the request has no
// verified token.
func RequireScopes(scopes ...string) func(http.Handler) http.Handler {
	return require(func(c *Claims) bool { return c.HasAllScopes(scopes...) }, strings.Join(scopes, " "))
}

// RequireRealmRoles is middleware for routes behind Verifier.Middleware: it
// answers 403 unless the user holds every one of the realm roles.
func RequireRealmRoles(roles ...string) func(http.Handler) http.Handler {
	return require(func(c *Claims) bool { return c.HasAllRealmRoles(roles...) }, "")
}

// RequireClientRoles is middleware for routes behind Verifier.Middleware: it
// answers 403 unless the user holds every one of the roles of the client.
func RequireClientRoles(clientID string, roles ...string) func(http.Handler) http.Handler {
	return require(func(c *Claims) bool { return c.HasAllClientRoles(clientID, roles...) }, "")
}

func require(ok func(*Claims) bool, scope string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, found := ClaimsFromContext(r.Context())
			if !found {
				writeBearerError(w, http.StatusUnauthorized, "", "", "")
				return
			}
			if !ok(claims) {
				if scope != "" {
					writeBearerError(w, http.StatusForbidden, "insufficient_scope", "The access token lacks a required scope", scope)
				} else {
					writeJSONError(w, http.StatusForbidden, "forbidden", "The user lacks a required role")
				}
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
