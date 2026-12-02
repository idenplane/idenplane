//go:build integration

package idenplane

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// createConfidentialClient creates a client that may use the
// client_credentials grant and returns its secret.
func createConfidentialClient(t *testing.T, baseURL, adminToken, realm, clientID string) string {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"clientId":     clientID,
		"name":         clientID,
		"clientType":   "CONFIDENTIAL",
		"redirectUris": []string{"http://localhost:4000/callback"},
		"grantTypes":   []string{"client_credentials"},
	})
	req, _ := http.NewRequest(http.MethodPost, baseURL+"/admin/realms/"+realm+"/clients", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+adminToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("create client request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		t.Fatalf("create client returned %d", resp.StatusCode)
	}
	var created struct {
		ClientSecret string `json:"clientSecret"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil || created.ClientSecret == "" {
		t.Fatalf("create client response has no clientSecret (%v)", err)
	}
	return created.ClientSecret
}

func clientCredentialsToken(t *testing.T, baseURL, realm, clientID, secret string) string {
	t.Helper()
	form := url.Values{
		"grant_type":    {"client_credentials"},
		"client_id":     {clientID},
		"client_secret": {secret},
	}
	resp, err := http.PostForm(baseURL+"/realms/"+realm+"/protocol/openid-connect/token", form)
	if err != nil {
		t.Fatalf("token request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("token endpoint returned %d", resp.StatusCode)
	}
	var tr TokenResponse
	if err := json.NewDecoder(resp.Body).Decode(&tr); err != nil || tr.AccessToken == "" {
		t.Fatalf("token response has no access_token (%v)", err)
	}
	return tr.AccessToken
}

func TestVerifierAgainstLiveServer(t *testing.T) {
	baseURL := envOr("IDENPLANE_URL", "http://localhost:3000")
	requireLiveServer(t, baseURL)

	adminToken := adminLogin(t,
		baseURL,
		envOr("IDENPLANE_ADMIN_USER", "admin"),
		envOr("IDENPLANE_ADMIN_PASSWORD", "e2e-test-admin-password"),
	)
	realm := fmt.Sprintf("go-sdk-verify-%d", time.Now().UnixNano())
	createRealm(t, baseURL, adminToken, realm)
	const clientID = "go-sdk-api"
	creds := createConfidentialClient(t, baseURL, adminToken, realm, clientID)
	issued := clientCredentialsToken(t, baseURL, realm, clientID, creds)

	ctx := context.Background()
	issuer := IssuerURL(baseURL, realm)

	v, err := NewVerifier(ctx, issuer, WithAudience(clientID))
	if err != nil {
		t.Fatalf("NewVerifier: %v", err)
	}
	claims, err := v.Verify(ctx, issued)
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if claims.Issuer != issuer || claims.AuthorizedParty != clientID || claims.Type != AccessTokenType {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	// The same token for an API that accepts another audience.
	other, err := NewVerifier(ctx, issuer, WithAudience("another-api"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Verify(ctx, issued); err == nil {
		t.Fatal("expected a token for another audience to be refused")
	}

	// A tampered token.
	parts := strings.Split(issued, ".")
	if _, err := v.Verify(ctx, parts[0]+"."+parts[1]+"."+strings.Repeat("A", len(parts[2]))); err == nil {
		t.Fatal("expected a tampered token to be refused")
	}

	// Introspection: the token is active, and stops being active once revoked.
	vi, err := NewVerifier(ctx, issuer, WithAudience(clientID), WithIntrospection(clientID, creds), WithIntrospectionAlways())
	if err != nil {
		t.Fatalf("NewVerifier with introspection: %v", err)
	}
	if _, err := vi.Verify(ctx, issued); err != nil {
		t.Fatalf("Verify with introspection: %v", err)
	}
	revoke := url.Values{"token": {issued}, "token_type_hint": {"access_token"}, "client_id": {clientID}, "client_secret": {creds}}
	resp, err := http.PostForm(baseURL+"/realms/"+realm+"/protocol/openid-connect/revoke", revoke)
	if err != nil {
		t.Fatalf("revoke: %v", err)
	}
	resp.Body.Close()
	if _, err := vi.Verify(ctx, issued); err == nil {
		t.Fatal("expected a revoked token to be refused with WithIntrospectionAlways")
	}

	// The middleware in front of a handler.
	fresh := clientCredentialsToken(t, baseURL, realm, clientID, creds)
	h := v.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, _ := ClaimsFromContext(r.Context())
		_, _ = w.Write([]byte(c.Subject))
	}))
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Authorization", "Bearer "+fresh)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.Len() == 0 {
		t.Fatalf("middleware: %d %s", rec.Code, rec.Body)
	}
}
