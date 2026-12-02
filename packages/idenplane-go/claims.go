package idenplane

import (
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4/jwt"
)

// RoleList is the shape of "realm_access" and of each "resource_access"
// entry in an Idenplane access token.
type RoleList struct {
	Roles []string `json:"roles"`
}

// Claims are the claims of a verified access token.
type Claims struct {
	// Issuer is "iss", the realm's issuer URL.
	Issuer string
	// Subject is "sub": the user's ID, or the client's for a
	// client-credentials token.
	Subject string
	// Audience is "aud".
	Audience []string
	// ExpiresAt is "exp".
	ExpiresAt time.Time
	// IssuedAt is "iat" (zero when absent).
	IssuedAt time.Time
	// NotBefore is "nbf" (zero when absent).
	NotBefore time.Time
	// ID is "jti".
	ID string
	// Type is "typ" ("Bearer" for an access token; empty when the token was
	// introspected).
	Type string
	// AuthorizedParty is "azp": the client the token was issued to.
	AuthorizedParty string
	// Scope is "scope", the space-separated granted scopes.
	Scope string
	// SessionID is "sid" (empty for client-credentials tokens).
	SessionID string
	// PreferredUsername is "preferred_username".
	PreferredUsername string
	// Email is "email".
	Email string
	// Name is "name".
	Name string
	// RealmAccess is "realm_access": the user's realm roles, including roles
	// held through groups and composite roles.
	RealmAccess RoleList
	// ResourceAccess is "resource_access": client roles by client ID.
	ResourceAccess map[string]RoleList
	// Raw holds every claim of the token as decoded JSON, for claims added by
	// protocol mappers.
	Raw map[string]any
}

func newClaims(r *jwt.Claims, p *tokenPayload, raw map[string]any) *Claims {
	c := &Claims{
		Issuer:            r.Issuer,
		Subject:           r.Subject,
		Audience:          []string(r.Audience),
		ID:                r.ID,
		Type:              p.Type,
		AuthorizedParty:   p.AuthorizedParty,
		Scope:             p.Scope,
		SessionID:         p.SessionID,
		PreferredUsername: p.PreferredUsername,
		Email:             p.Email,
		Name:              p.Name,
		RealmAccess:       p.RealmAccess,
		ResourceAccess:    p.ResourceAccess,
		Raw:               raw,
	}
	if r.Expiry != nil {
		c.ExpiresAt = r.Expiry.Time()
	}
	if r.IssuedAt != nil {
		c.IssuedAt = r.IssuedAt.Time()
	}
	if r.NotBefore != nil {
		c.NotBefore = r.NotBefore.Time()
	}
	return c
}

// Scopes returns the granted scopes ("scope", split on spaces).
func (c *Claims) Scopes() []string {
	return strings.Fields(c.Scope)
}

// HasScope reports whether the token was granted scope.
func (c *Claims) HasScope(scope string) bool {
	for _, s := range c.Scopes() {
		if s == scope {
			return true
		}
	}
	return false
}

// HasAllScopes reports whether the token was granted every one of scopes.
func (c *Claims) HasAllScopes(scopes ...string) bool {
	for _, s := range scopes {
		if !c.HasScope(s) {
			return false
		}
	}
	return true
}

// RealmRoles returns the user's realm roles ("realm_access.roles").
func (c *Claims) RealmRoles() []string {
	return c.RealmAccess.Roles
}

// HasRealmRole reports whether the user holds the realm role.
func (c *Claims) HasRealmRole(role string) bool {
	return contains(c.RealmAccess.Roles, role)
}

// HasAllRealmRoles reports whether the user holds every one of the realm roles.
func (c *Claims) HasAllRealmRoles(roles ...string) bool {
	for _, r := range roles {
		if !c.HasRealmRole(r) {
			return false
		}
	}
	return true
}

// ClientRoles returns the user's roles of a client
// ("resource_access.<clientID>.roles").
func (c *Claims) ClientRoles(clientID string) []string {
	return c.ResourceAccess[clientID].Roles
}

// HasClientRole reports whether the user holds the role of the client.
func (c *Claims) HasClientRole(clientID, role string) bool {
	return contains(c.ClientRoles(clientID), role)
}

// HasAllClientRoles reports whether the user holds every one of the roles of
// the client.
func (c *Claims) HasAllClientRoles(clientID string, roles ...string) bool {
	for _, r := range roles {
		if !c.HasClientRole(clientID, r) {
			return false
		}
	}
	return true
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
