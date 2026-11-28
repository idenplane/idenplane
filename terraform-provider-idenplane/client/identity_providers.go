// Package client provides HTTP client functionality for Idenplane API communication
package client

import (
	"context"
	"fmt"
	"net/url"
)

// SecretPlaceholder is what the API returns in place of a stored secret
// (client secrets are encrypted at rest and never read back). Sending it on
// an update keeps the stored value.
const SecretPlaceholder = "••••••"

// IdentityProvider is an external identity provider a realm brokers sign-in to
// (/admin/realms/{realm}/identity-providers): OpenID Connect, OAuth 2.0 or
// SAML 2.0, with Idenplane as the client or service provider.
type IdentityProvider struct {
	ID               string           `json:"id"`
	RealmID          string           `json:"realmId,omitempty"`
	Alias            string           `json:"alias"`
	DisplayName      *string          `json:"displayName,omitempty"`
	Enabled          bool             `json:"enabled"`
	ProviderType     string           `json:"providerType"`
	ClientID         string           `json:"clientId"`
	ClientSecret     string           `json:"clientSecret,omitempty"`
	AuthorizationURL string           `json:"authorizationUrl"`
	TokenURL         string           `json:"tokenUrl"`
	UserinfoURL      *string          `json:"userinfoUrl,omitempty"`
	JwksURL          *string          `json:"jwksUrl,omitempty"`
	Issuer           *string          `json:"issuer,omitempty"`
	DefaultScopes    string           `json:"defaultScopes"`
	TrustEmail       bool             `json:"trustEmail"`
	LinkOnly         bool             `json:"linkOnly"`
	SyncUserProfile  bool             `json:"syncUserProfile"`
	SamlConfig       *SamlConfig      `json:"samlConfig,omitempty"`
	SamlSP           *SamlSPEndpoints `json:"samlSp,omitempty"`
	CreatedAt        string           `json:"createdAt,omitempty"`
	UpdatedAt        string           `json:"updatedAt,omitempty"`
}

// SamlConfig is a SAML 2.0 provider's settings (providerType "saml"). The
// server fills in a default for each optional field left out.
type SamlConfig struct {
	EntityID             string          `json:"entityId"`
	SsoURL               string          `json:"ssoUrl"`
	SsoBinding           string          `json:"ssoBinding,omitempty"`
	SigningCertificates  []string        `json:"signingCertificates"`
	NameIDFormat         string          `json:"nameIdFormat,omitempty"`
	SignAuthnRequests    *bool           `json:"signAuthnRequests,omitempty"`
	WantAssertionsSigned *bool           `json:"wantAssertionsSigned,omitempty"`
	WantResponseSigned   *bool           `json:"wantResponseSigned,omitempty"`
	AllowSha1            *bool           `json:"allowSha1,omitempty"`
	SloURL               *string         `json:"sloUrl,omitempty"`
	ClockSkewSeconds     *int64          `json:"clockSkewSeconds,omitempty"`
	SubjectAttribute     *string         `json:"subjectAttribute,omitempty"`
	UsernameSource       string          `json:"usernameSource,omitempty"`
	Attributes           *SamlAttributes `json:"attributes,omitempty"`
}

// SamlAttributes names the SAML attributes the broker reads into the user.
type SamlAttributes struct {
	Email     *string `json:"email,omitempty"`
	FirstName *string `json:"firstName,omitempty"`
	LastName  *string `json:"lastName,omitempty"`
	Username  *string `json:"username,omitempty"`
}

// SamlSPEndpoints are Idenplane's own SAML endpoints for a provider, to enter
// at the identity provider.
type SamlSPEndpoints struct {
	EntityID    string `json:"entityId"`
	AcsURL      string `json:"acsUrl"`
	MetadataURL string `json:"metadataUrl"`
}

// IdentityProviderRequest is the body of a create or an update (alias left
// out). Fields left nil are not changed, except the four nullable ones
// (displayName, userinfoUrl, jwksUrl, issuer): they are always sent, so that
// removing one from the configuration clears it.
type IdentityProviderRequest struct {
	Alias            string      `json:"alias,omitempty"`
	DisplayName      *string     `json:"displayName"`
	Enabled          *bool       `json:"enabled,omitempty"`
	ProviderType     string      `json:"providerType,omitempty"`
	ClientID         *string     `json:"clientId,omitempty"`
	ClientSecret     *string     `json:"clientSecret,omitempty"`
	AuthorizationURL *string     `json:"authorizationUrl,omitempty"`
	TokenURL         *string     `json:"tokenUrl,omitempty"`
	UserinfoURL      *string     `json:"userinfoUrl"`
	JwksURL          *string     `json:"jwksUrl"`
	Issuer           *string     `json:"issuer"`
	DefaultScopes    *string     `json:"defaultScopes,omitempty"`
	TrustEmail       *bool       `json:"trustEmail,omitempty"`
	LinkOnly         *bool       `json:"linkOnly,omitempty"`
	SyncUserProfile  *bool       `json:"syncUserProfile,omitempty"`
	SamlConfig       *SamlConfig `json:"samlConfig,omitempty"`
}

// IdentityProvidersClient calls the identity provider endpoints.
type IdentityProvidersClient struct {
	httpClient *HTTPClient
}

// NewIdentityProvidersClient creates a new IdentityProvidersClient
func NewIdentityProvidersClient(httpClient *HTTPClient) *IdentityProvidersClient {
	return &IdentityProvidersClient{httpClient: httpClient}
}

func idpPath(realmName string, alias ...string) string {
	p := fmt.Sprintf("/admin/realms/%s/identity-providers", url.PathEscape(realmName))
	if len(alias) > 0 {
		p += "/" + url.PathEscape(alias[0])
	}
	return p
}

// CreateIdentityProvider creates an identity provider.
func (c *IdentityProvidersClient) CreateIdentityProvider(ctx context.Context, realmName string, req IdentityProviderRequest) (*IdentityProvider, error) {
	var idp IdentityProvider
	if err := c.httpClient.PostJSON(ctx, idpPath(realmName), req, nil, &idp); err != nil {
		return nil, fmt.Errorf("failed to create identity provider: %w", err)
	}
	return &idp, nil
}

// ListIdentityProviders returns the realm's identity providers.
func (c *IdentityProvidersClient) ListIdentityProviders(ctx context.Context, realmName string) ([]IdentityProvider, error) {
	var idps []IdentityProvider
	if err := c.httpClient.GetJSON(ctx, idpPath(realmName), nil, &idps); err != nil {
		return nil, fmt.Errorf("failed to list identity providers: %w", err)
	}
	return idps, nil
}

// GetIdentityProvider returns one identity provider by alias.
func (c *IdentityProvidersClient) GetIdentityProvider(ctx context.Context, realmName, alias string) (*IdentityProvider, error) {
	var idp IdentityProvider
	if err := c.httpClient.GetJSON(ctx, idpPath(realmName, alias), nil, &idp); err != nil {
		return nil, fmt.Errorf("failed to get identity provider %s: %w", alias, err)
	}
	return &idp, nil
}

// UpdateIdentityProvider changes an identity provider (the alias cannot change).
func (c *IdentityProvidersClient) UpdateIdentityProvider(ctx context.Context, realmName, alias string, req IdentityProviderRequest) (*IdentityProvider, error) {
	req.Alias = ""
	var idp IdentityProvider
	if err := c.httpClient.PutJSON(ctx, idpPath(realmName, alias), req, &idp); err != nil {
		return nil, fmt.Errorf("failed to update identity provider %s: %w", alias, err)
	}
	return &idp, nil
}

// DeleteIdentityProvider deletes an identity provider.
func (c *IdentityProvidersClient) DeleteIdentityProvider(ctx context.Context, realmName, alias string) error {
	if _, err := c.httpClient.Delete(ctx, idpPath(realmName, alias), nil); err != nil {
		return fmt.Errorf("failed to delete identity provider %s: %w", alias, err)
	}
	return nil
}
