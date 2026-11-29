// Package client provides HTTP client functionality for Idenplane API communication
package client

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// idpServer answers one request, checking its method and path, and records
// the body it was sent.
func idpServer(t *testing.T, method, path string, status int, reply interface{}, body *map[string]interface{}) *HTTPClient {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != method {
			t.Errorf("method: want %s, got %s", method, r.Method)
		}
		if r.URL.EscapedPath() != path {
			t.Errorf("path: want %s, got %s", path, r.URL.EscapedPath())
		}
		if body != nil {
			raw, _ := io.ReadAll(r.Body)
			if err := json.Unmarshal(raw, body); err != nil {
				t.Errorf("request body is not JSON: %s", raw)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if reply != nil {
			_ = json.NewEncoder(w).Encode(reply)
		}
	}))
	t.Cleanup(server.Close)
	c, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("client: %v", err)
	}
	return c
}

func TestIdentityProvidersClient_Create(t *testing.T) {
	var sent map[string]interface{}
	c := idpServer(t, http.MethodPost, "/admin/realms/test-realm/identity-providers", http.StatusCreated,
		IdentityProvider{ID: "idp-1", Alias: "google", ProviderType: "oidc", ClientSecret: SecretPlaceholder}, &sent)

	enabled := true
	idp, err := NewIdentityProvidersClient(c).CreateIdentityProvider(context.Background(), "test-realm", IdentityProviderRequest{
		Alias:            "google",
		ProviderType:     "oidc",
		Enabled:          &enabled,
		ClientID:         strPtr("cid"),
		ClientSecret:     strPtr("s3cret"),
		AuthorizationURL: strPtr("https://accounts.google.com/o/oauth2/v2/auth"),
		TokenURL:         strPtr("https://oauth2.googleapis.com/token"),
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if idp.ID != "idp-1" || idp.ClientSecret != SecretPlaceholder {
		t.Errorf("unexpected reply %+v", idp)
	}
	for k, want := range map[string]interface{}{"alias": "google", "providerType": "oidc", "clientId": "cid", "clientSecret": "s3cret", "enabled": true} {
		if sent[k] != want {
			t.Errorf("body %s: want %v, got %v", k, want, sent[k])
		}
	}
	// Nullable fields are sent as null so that an update can clear them.
	for _, k := range []string{"displayName", "userinfoUrl", "jwksUrl", "issuer"} {
		if v, ok := sent[k]; !ok || v != nil {
			t.Errorf("body %s: want null, got %v (present: %v)", k, v, ok)
		}
	}
	if _, ok := sent["samlConfig"]; ok {
		t.Errorf("samlConfig sent for an OIDC provider")
	}
}

func TestIdentityProvidersClient_CreateSaml(t *testing.T) {
	var sent map[string]interface{}
	c := idpServer(t, http.MethodPost, "/admin/realms/r/identity-providers", http.StatusCreated, IdentityProvider{
		Alias: "okta", ProviderType: "saml",
		SamlConfig: &SamlConfig{EntityID: "e", SsoURL: "https://idp/sso", SigningCertificates: []string{"PEM"}},
		SamlSP:     &SamlSPEndpoints{EntityID: "sp", AcsURL: "https://auth/acs", MetadataURL: "https://auth/md"},
	}, &sent)

	idp, err := NewIdentityProvidersClient(c).CreateIdentityProvider(context.Background(), "r", IdentityProviderRequest{
		Alias: "okta", ProviderType: "saml",
		SamlConfig: &SamlConfig{EntityID: "e", SsoURL: "https://idp/sso", SigningCertificates: []string{"PEM"},
			Attributes: &SamlAttributes{Email: strPtr("mail")}},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if idp.SamlSP == nil || idp.SamlSP.AcsURL != "https://auth/acs" {
		t.Errorf("samlSp not read: %+v", idp.SamlSP)
	}
	cfg, _ := sent["samlConfig"].(map[string]interface{})
	if cfg["entityId"] != "e" || cfg["ssoUrl"] != "https://idp/sso" {
		t.Errorf("samlConfig body: %v", cfg)
	}
	if attrs, _ := cfg["attributes"].(map[string]interface{}); attrs["email"] != "mail" {
		t.Errorf("samlConfig.attributes body: %v", cfg["attributes"])
	}
	if _, ok := sent["clientId"]; ok {
		t.Errorf("clientId sent for a SAML provider")
	}
}

func TestIdentityProvidersClient_List(t *testing.T) {
	c := idpServer(t, http.MethodGet, "/admin/realms/test-realm/identity-providers", http.StatusOK,
		[]IdentityProvider{{Alias: "a"}, {Alias: "b"}}, nil)
	idps, err := NewIdentityProvidersClient(c).ListIdentityProviders(context.Background(), "test-realm")
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(idps) != 2 {
		t.Errorf("want 2 providers, got %d", len(idps))
	}
}

func TestIdentityProvidersClient_Get(t *testing.T) {
	c := idpServer(t, http.MethodGet, "/admin/realms/test-realm/identity-providers/google", http.StatusOK,
		IdentityProvider{Alias: "google", DefaultScopes: "openid email profile"}, nil)
	idp, err := NewIdentityProvidersClient(c).GetIdentityProvider(context.Background(), "test-realm", "google")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if idp.DefaultScopes != "openid email profile" {
		t.Errorf("defaultScopes: %q", idp.DefaultScopes)
	}
}

func TestIdentityProvidersClient_UpdateLeavesAliasOut(t *testing.T) {
	var sent map[string]interface{}
	c := idpServer(t, http.MethodPut, "/admin/realms/test-realm/identity-providers/google", http.StatusOK,
		IdentityProvider{Alias: "google"}, &sent)
	_, err := NewIdentityProvidersClient(c).UpdateIdentityProvider(context.Background(), "test-realm", "google",
		IdentityProviderRequest{Alias: "google", DisplayName: strPtr("Google")})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if _, ok := sent["alias"]; ok {
		t.Errorf("alias sent on update (the update DTO has no alias)")
	}
	if sent["displayName"] != "Google" {
		t.Errorf("displayName: %v", sent["displayName"])
	}
}

func TestIdentityProvidersClient_Delete(t *testing.T) {
	c := idpServer(t, http.MethodDelete, "/admin/realms/test-realm/identity-providers/google", http.StatusNoContent, nil, nil)
	if err := NewIdentityProvidersClient(c).DeleteIdentityProvider(context.Background(), "test-realm", "google"); err != nil {
		t.Fatalf("delete: %v", err)
	}
}

func TestIdentityProvidersClient_ValidationMessages(t *testing.T) {
	c := idpServer(t, http.MethodPost, "/admin/realms/r/identity-providers", http.StatusBadRequest,
		map[string]interface{}{"message": []string{"tokenUrl must be a URL address", "clientId should not be empty"}, "error": "Bad Request"}, nil)
	_, err := NewIdentityProvidersClient(c).CreateIdentityProvider(context.Background(), "r", IdentityProviderRequest{Alias: "x"})
	if err == nil || !strings.Contains(err.Error(), "tokenUrl must be a URL address; clientId should not be empty") {
		t.Errorf("want both validation messages, got %v", err)
	}
}
