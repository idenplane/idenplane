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
// the request context (see ClaimsFromContext). WithDPoP also accepts
// "Authorization: DPoP <token>" paired with a valid DPoP proof.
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
		token, useDPoP, problem := authorizationToken(r, v.opts.dpop != nil)
		switch problem {
		case "":
		case "missing":
			writeAuthError(w, http.StatusUnauthorized, "", "", "", v.opts.dpop != nil)
			return
		default:
			writeAuthError(w, http.StatusBadRequest, "invalid_request", problem, "", useDPoP)
			return
		}

		var opts []VerifyOption
		if cert := peerCertificate(r); cert != nil {
			opts = append(opts, WithClientCertificate(cert))
		}
		if useDPoP {
			requestURL := dpopRequestURL(r)
			if resolve := v.opts.dpop.RequestURL; resolve != nil {
				requestURL = resolve(r)
			}
			opts = append(opts, WithDPoPProof(r.Method, requestURL, r.Header.Values("DPoP")...))
		}
		claims, err := v.Verify(r.Context(), token, opts...)
		if err != nil {
			v.writeVerifyError(w, err, useDPoP)
			return
		}
		next.ServeHTTP(w, r.WithContext(ContextWithClaims(r.Context(), claims)))
	})
}

func dpopRequestURL(r *http.Request) string {
	u := *r.URL
	u.Scheme = "http"
	if r.TLS != nil {
		u.Scheme = "https"
	}
	u.Host = r.Host
	return u.String()
}

func peerCertificate(r *http.Request) *x509.Certificate {
	if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
		return nil
	}
	return r.TLS.PeerCertificates[0]
}

// authorizationToken extracts a Bearer or enabled DPoP credential.
// The problem is "missing" when no supported scheme was presented, and a
// description when the header is malformed.
func authorizationToken(r *http.Request, dpopEnabled bool) (string, bool, string) {
	values := r.Header.Values("Authorization")
	if len(values) == 0 {
		return "", false, "missing"
	}
	if len(values) > 1 {
		return "", false, "more than one Authorization header"
	}
	scheme, token, _ := strings.Cut(values[0], " ")
	useDPoP := dpopEnabled && strings.EqualFold(scheme, "DPoP")
	if !useDPoP && !strings.EqualFold(scheme, "Bearer") {
		return "", false, "missing"
	}
	token = strings.TrimLeft(token, " ")
	if token == "" || !isB64Token(token) {
		if useDPoP {
			return "", true, "malformed DPoP token"
		}
		return "", false, "malformed bearer token"
	}
	return token, useDPoP, ""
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

func (v *Verifier) writeVerifyError(w http.ResponseWriter, err error, useDPoP bool) {
	var dpopErr *dpopTokenError
	if errors.As(err, &dpopErr) {
		writeAuthError(w, http.StatusUnauthorized, dpopErr.code, dpopErr.description, "", v.opts.dpop != nil)
		return
	}
	var e *Error
	if errors.As(err, &e) {
		switch e.Code {
		case ErrCodeTokenExpired:
			writeAuthError(w, http.StatusUnauthorized, "invalid_token", "The access token expired", "", useDPoP)
			return
		case ErrCodeInvalidToken:
			writeAuthError(w, http.StatusUnauthorized, "invalid_token", "The access token is invalid", "", useDPoP)
			return
		}
	}
	// The realm's keys or its introspection endpoint could not be reached:
	// not the client's fault.
	writeJSONError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "The access token could not be checked")
}

// writeAuthError answers with a Bearer or DPoP challenge and a JSON body.
func writeAuthError(w http.ResponseWriter, status int, code, description, scope string, dpop bool) {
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
	if dpop {
		challenge = "DPoP"
		if code == "" {
			challenge = "Bearer, DPoP"
		}
		params = append(params, dpopAlgs)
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
				writeAuthError(w, http.StatusUnauthorized, "", "", "", false)
				return
			}
			if !ok(claims) {
				if scope != "" {
					_, bound := dpopBinding(claims.Raw)
					writeAuthError(w, http.StatusForbidden, "insufficient_scope", "The access token lacks a required scope", scope, bound)
				} else {
					writeJSONError(w, http.StatusForbidden, "forbidden", "The user lacks a required role")
				}
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
