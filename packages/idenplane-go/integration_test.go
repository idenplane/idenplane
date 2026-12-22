//go:build integration

// Integration tests against a real Idenplane instance.
// Run with go test -tags=integration -v ./...
//
// Environment variables:
//
//	IDENPLANE_URL             (default: http://localhost:3000)
//	IDENPLANE_ADMIN_TOKEN     (admin API key, default: dev-admin-key)
//	IDENPLANE_ADMIN_USER      (default: admin)
//	IDENPLANE_ADMIN_PASSWORD  (default: e2e-test-admin-password)
package idenplane

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// adminLogin exchanges the bootstrapped admin's credentials for a bearer token.
func adminLogin(t *testing.T, baseURL, username, password string) string {
	t.Helper()

	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	client := http.Client{Timeout: DefaultHTTPTimeout}
	resp, err := client.Post(baseURL+"/admin/auth/login", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("admin login request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin login returned %d", resp.StatusCode)
	}

	var parsed struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		t.Fatalf("decode admin login response: %v", err)
	}
	if parsed.AccessToken == "" {
		t.Fatal("admin login response had no access_token")
	}
	return parsed.AccessToken
}

// The user CRUD and verifier tests also exercise admin login. Other tests use
// the admin API key so they don't consume the admin login rate limit.
func createRealm(t *testing.T, baseURL, adminToken, name string) *Client {
	t.Helper()

	cfg := Config{ServerURL: baseURL, Realm: name, ClientID: name + "-client", AdminToken: adminToken}
	if adminToken == "" {
		cfg.AdminAPIKey = envOr("IDENPLANE_ADMIN_TOKEN", "dev-admin-key")
	}
	client := NewClient(cfg)
	realmsURL := baseURL + "/admin/realms"
	resp, err := client.doRequest(context.Background(), "create realm", http.MethodPost, realmsURL, map[string]string{"name": name}, nil)
	if err != nil {
		t.Fatalf("create realm %s: %v", name, err)
	}
	resp.Body.Close()
	// Realm deletion cascades to every fixture, even if a test fails partway.
	t.Cleanup(func() {
		resp, err := client.doRequest(context.Background(), "delete realm", http.MethodDelete, realmsURL+"/"+name, nil, nil)
		if err != nil {
			t.Errorf("delete realm %s: %v", name, err)
			return
		}
		resp.Body.Close()
	})
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		t.Fatalf("create realm %s returned %d", name, resp.StatusCode)
	}
	return client
}

func newLiveClient(t *testing.T) *Client {
	t.Helper()
	baseURL := strings.TrimRight(envOr("IDENPLANE_URL", "http://localhost:3000"), "/")
	requireLiveServer(t, baseURL)
	return createRealm(t, baseURL, "", fmt.Sprintf("go-sdk-it-%d", time.Now().UnixNano()))
}

// Use the SDK's authenticated transport for admin endpoints without a Go
// service method, relative to the test realm.
func realmRequest(t *testing.T, client *Client, method, path string, body, result any) {
	t.Helper()
	endpoint := client.config.ServerURL + "/admin/realms/" + client.config.Realm + path
	resp, err := client.doRequest(context.Background(), "realm request", method, endpoint, body, nil)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	if result != nil {
		if err := json.NewDecoder(resp.Body).Decode(result); err != nil {
			t.Fatalf("decode %s %s: %v", method, path, err)
		}
	}
}

func requireLiveServer(t *testing.T, baseURL string) {
	t.Helper()
	client := http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(baseURL + "/health")
	if err != nil {
		t.Skipf("no Idenplane instance reachable at %s — start one and set IDENPLANE_URL (%v)", baseURL, err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Skipf("%s/health returned %d", baseURL, resp.StatusCode)
	}
}

func checkLiveTimestamps(t *testing.T, createdAt, updatedAt string) {
	t.Helper()
	for _, stamp := range []string{createdAt, updatedAt} {
		if _, err := time.Parse(time.RFC3339Nano, stamp); err != nil {
			t.Fatalf("invalid admin timestamp: %v", err)
		}
	}
}

func createLiveUser(t *testing.T, client *Client) *User {
	t.Helper()
	username := "user-" + client.config.Realm
	user, err := client.Users.Create(context.Background(), CreateUserRequest{
		Username: username,
		Email:    username + "@example.com",
		Enabled:  true,
	})
	if err != nil {
		t.Fatalf("Users.Create: %v", err)
	}
	if user.ID == "" || user.Username != username || user.Email != username+"@example.com" || !user.Enabled {
		t.Fatalf("unexpected Users.Create record: %+v", user)
	}
	checkLiveTimestamps(t, user.CreatedAt, user.UpdatedAt)
	return user
}

func TestUserServiceAgainstLiveServer(t *testing.T) {
	baseURL := strings.TrimRight(envOr("IDENPLANE_URL", "http://localhost:3000"), "/")
	requireLiveServer(t, baseURL)

	adminToken := adminLogin(t,
		baseURL,
		envOr("IDENPLANE_ADMIN_USER", "admin"),
		envOr("IDENPLANE_ADMIN_PASSWORD", "e2e-test-admin-password"),
	)

	realmName := fmt.Sprintf("go-sdk-it-%d", time.Now().UnixNano())
	client := createRealm(t, baseURL, adminToken, realmName)
	ctx := context.Background()
	created := createLiveUser(t, client)

	if err := client.Users.ResetPassword(ctx, created.ID, "Temporary-7!"+rand.Text(), true); err != nil {
		t.Fatalf("Users.ResetPassword: %v", err)
	}
	// The admin GET exposes this flag separately from the fields in SDK User.
	var details struct {
		PasswordChangeRequired bool `json:"passwordChangeRequired"`
	}
	realmRequest(t, client, http.MethodGet, "/users/"+created.ID, nil, &details)
	if !details.PasswordChangeRequired {
		t.Fatal("temporary password did not require a change on next sign-in")
	}

	firstName, enabled := "Ada", false
	if err := client.Users.Update(ctx, created.ID, UpdateUserRequest{FirstName: &firstName, Enabled: &enabled}); err != nil {
		t.Fatalf("Users.Update: %v", err)
	}
	fetched, err := client.Users.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Users.Get: %v", err)
	}
	if fetched.ID != created.ID || fetched.Email != created.Email || fetched.FirstName != firstName || fetched.Enabled {
		t.Fatalf("unexpected user after partial update: %+v", fetched)
	}

	// A second user makes the page size, total and username filter observable.
	if _, err := client.Users.Create(ctx, CreateUserRequest{Username: "other-" + realmName, Enabled: true}); err != nil {
		t.Fatalf("create second user: %v", err)
	}
	users, total, err := client.Users.List(ctx, ListUsersParams{Limit: 1})
	if err != nil {
		t.Fatalf("Users.List: %v", err)
	}
	if total != 2 || len(users) != 1 {
		t.Fatalf("expected 1 of 2 users, got %d of %d", len(users), total)
	}
	users, total, err = client.Users.List(ctx, ListUsersParams{Username: created.Username})
	if err != nil {
		t.Fatalf("filtered Users.List: %v", err)
	}
	if total != 1 || len(users) != 1 {
		t.Fatalf("expected 1 matching user, got %d of %d", len(users), total)
	}
	if users[0].ID != created.ID || users[0].FirstName != firstName {
		t.Fatalf("unexpected filtered result for %s: %+v", created.Username, users[0])
	}

	if err := client.Users.Delete(ctx, created.ID); err != nil {
		t.Fatalf("Users.Delete: %v", err)
	}

	if _, err := client.Users.Get(ctx, created.ID); !errors.Is(err, ErrUserNotFound(created.ID)) {
		t.Fatalf("Users.Get after deletion: expected user not found, got %v", err)
	}
}

func TestUserAttributesAgainstLiveServer(t *testing.T) {
	client := newLiveClient(t)
	ctx := context.Background()
	user := createLiveUser(t, client)
	define := func(name, displayName, kind string, order int) string {
		t.Helper()
		var definition struct {
			ID string `json:"id"`
		}
		realmRequest(t, client, http.MethodPost, "/custom-attributes", map[string]any{
			"name":        name,
			"displayName": displayName,
			"type":        kind,
			"sortOrder":   order,
		}, &definition)
		if definition.ID == "" {
			t.Fatalf("missing definition ID for %q", name)
		}
		return definition.ID
	}
	teamID := define("team", "Team", "text", 0)
	levelID := define("level", "Job level", "number", 1)
	if got, err := client.Users.GetAttributes(ctx, user.ID); err != nil || len(got) != 0 {
		t.Fatalf("GetAttributes before setting values: got %+v, %v", got, err)
	}

	want := []UserAttribute{
		{AttributeID: teamID, Name: "team", DisplayName: "Team", Type: "text", Value: "Support"},
		{AttributeID: levelID, Name: "level", DisplayName: "Job level", Type: "number", Value: "7"},
	}
	checkValues := func(values map[string]string) {
		t.Helper()
		stored, err := client.Users.SetAttributes(ctx, user.ID, values)
		if err != nil {
			t.Fatalf("SetAttributes: %v", err)
		}
		if !slices.Equal(stored, want) {
			t.Fatalf("SetAttributes = %+v, want %+v", stored, want)
		}
		fetched, err := client.Users.GetAttributes(ctx, user.ID)
		if err != nil {
			t.Fatalf("GetAttributes: %v", err)
		}
		if !slices.Equal(fetched, want) {
			t.Fatalf("GetAttributes = %+v, want %+v", fetched, want)
		}
	}
	checkValues(map[string]string{"level": "7", "team": "Support"})
	// A partial PUT preserves the omitted value and returns both in display order.
	want[0].Value = "Engineering"
	checkValues(map[string]string{"team": "Engineering"})

	_, err := client.Users.SetAttributes(ctx, user.ID, map[string]string{"unknown": "value"})
	if !errors.Is(err, ErrServerError("")) || !strings.Contains(err.Error(), "status 400") || !strings.Contains(err.Error(), "Unknown attribute") {
		t.Fatalf("expected a 400 for an unknown attribute, got %v", err)
	}
}

func TestGroupServiceAgainstLiveServer(t *testing.T) {
	client := newLiveClient(t)
	ctx := context.Background()
	user := createLiveUser(t, client)
	parent, err := client.Groups.Create(ctx, CreateGroupRequest{Name: "parent-" + client.config.Realm})
	if err != nil {
		t.Fatalf("Groups.Create parent: %v", err)
	}
	if parent.ID == "" || parent.ParentID != "" {
		t.Fatalf("unexpected parent group: %+v", parent)
	}
	name := "team-" + client.config.Realm
	group, err := client.Groups.Create(ctx, CreateGroupRequest{Name: name, ParentID: parent.ID})
	if err != nil {
		t.Fatalf("Groups.Create: %v", err)
	}
	if group.ID == "" || group.Name != name || group.ParentID != parent.ID || group.RealmID == "" {
		t.Fatalf("unexpected child group: %+v", group)
	}
	checkLiveTimestamps(t, group.CreatedAt, group.UpdatedAt)
	description := "Support team"
	updated, err := client.Groups.Update(ctx, group.ID, UpdateGroupRequest{Description: &description})
	if err != nil {
		t.Fatalf("Groups.Update: %v", err)
	}
	if updated.ID != group.ID || updated.Description != description || updated.ParentID != parent.ID || updated.Name != name {
		t.Fatalf("unexpected group after partial update: %+v", updated)
	}
	fetched, err := client.Groups.Get(ctx, group.ID)
	if err != nil || *fetched != *updated {
		t.Fatalf("Groups.Get = %+v, %v, want %+v", fetched, err, updated)
	}
	groups, err := client.Groups.List(ctx)
	if err != nil {
		t.Fatalf("Groups.List: %v", err)
	}
	if !slices.ContainsFunc(groups, func(g *Group) bool { return g != nil && *g == *updated }) {
		t.Fatalf("Groups.List missing updated group %+v", updated)
	}

	userGroups := "/users/" + user.ID + "/groups"
	membership := userGroups + "/" + group.ID
	realmRequest(t, client, http.MethodPut, membership, nil, nil)
	var memberships []Group
	realmRequest(t, client, http.MethodGet, userGroups, nil, &memberships)
	if len(memberships) != 1 || memberships[0].ID != group.ID || memberships[0].Name != name {
		t.Fatalf("unexpected groups for user %s: %+v", user.ID, memberships)
	}
	var members []User
	memberPath := "/groups/" + group.ID + "/members"
	realmRequest(t, client, http.MethodGet, memberPath, nil, &members)
	if len(members) != 1 || members[0].ID != user.ID || members[0].Username != user.Username {
		t.Fatalf("unexpected members of group %s: %+v", group.ID, members)
	}
	realmRequest(t, client, http.MethodDelete, membership, nil, nil)
	realmRequest(t, client, http.MethodGet, memberPath, nil, &members)
	if len(members) != 0 {
		t.Fatalf("members after removal: %+v", members)
	}

	if err := client.Groups.Delete(ctx, group.ID); err != nil {
		t.Fatalf("Groups.Delete: %v", err)
	}
	if _, err := client.Groups.Get(ctx, group.ID); !errors.Is(err, ErrGroupNotFound(group.ID)) {
		t.Fatalf("Groups.Get after deletion: expected group not found, got %v", err)
	}
}

func TestRoleServiceAgainstLiveServer(t *testing.T) {
	client := newLiveClient(t)
	ctx := context.Background()
	user := createLiveUser(t, client)
	name := "reader-" + client.config.Realm
	role, err := client.Roles.Create(ctx, CreateRoleRequest{Name: name, Description: "Read reports"})
	if err != nil {
		t.Fatalf("Roles.Create: %v", err)
	}
	if role.ID == "" || role.RealmID == "" || role.ClientID != "" || role.Name != name || role.Description != "Read reports" {
		t.Fatalf("unexpected realm role: %+v", role)
	}
	checkLiveTimestamps(t, role.CreatedAt, role.UpdatedAt)
	renamed := "auditor-" + client.config.Realm
	updated, err := client.Roles.Update(ctx, name, UpdateRoleRequest{Name: &renamed})
	if err != nil {
		t.Fatalf("Roles.Update: %v", err)
	}
	if updated.ID != role.ID || updated.Name != renamed || updated.Description != role.Description {
		t.Fatalf("unexpected renamed role: %+v", updated)
	}
	fetched, err := client.Roles.Get(ctx, renamed)
	if err != nil || *fetched != *updated {
		t.Fatalf("Roles.Get = %+v, %v, want %+v", fetched, err, updated)
	}
	roles, err := client.Roles.List(ctx)
	if err != nil {
		t.Fatalf("Roles.List: %v", err)
	}
	if !slices.ContainsFunc(roles, func(r *Role) bool { return r != nil && *r == *updated }) {
		t.Fatalf("Roles.List missing renamed role %+v", updated)
	}

	mapping := "/users/" + user.ID + "/role-mappings/realm"
	body := map[string][]string{"roleNames": {renamed}}
	realmRequest(t, client, http.MethodPost, mapping, body, nil)
	var assigned []Role
	realmRequest(t, client, http.MethodGet, mapping, nil, &assigned)
	if len(assigned) != 1 || assigned[0].ID != role.ID || assigned[0].Name != renamed {
		t.Fatalf("unexpected role mappings for user %s: %+v", user.ID, assigned)
	}
	realmRequest(t, client, http.MethodDelete, mapping, body, nil)
	realmRequest(t, client, http.MethodGet, mapping, nil, &assigned)
	if len(assigned) != 0 {
		t.Fatalf("role mappings after removal: %+v", assigned)
	}

	if err := client.Roles.Delete(ctx, renamed); err != nil {
		t.Fatalf("Roles.Delete: %v", err)
	}
	if _, err := client.Roles.Get(ctx, renamed); !errors.Is(err, ErrRoleNotFound(renamed)) {
		t.Fatalf("Roles.Get after deletion: expected role not found, got %v", err)
	}
}

func TestDiscoveryAgainstLiveServer(t *testing.T) {
	client := newLiveClient(t)
	discovery := NewDiscoveryClient(client.Config())
	got, err := discovery.Get(context.Background())
	if err != nil {
		t.Fatalf("discovery.Get: %v", err)
	}
	issuer := IssuerURL(client.config.ServerURL, client.config.Realm)
	protocol := issuer + "/protocol/openid-connect"
	want := OpenIDConfiguration{
		Issuer:                issuer,
		AuthorizationEndpoint: protocol + "/auth",
		TokenEndpoint:         protocol + "/token",
		UserinfoEndpoint:      protocol + "/userinfo",
		JwksURI:               protocol + "/certs",
		EndSessionEndpoint:    protocol + "/logout",
		RevocationEndpoint:    protocol + "/revoke",
		IntrospectionEndpoint: protocol + "/token/introspect",
	}
	if *got != want {
		t.Fatalf("discovery.Get = %+v, want %+v", got, want)
	}
}
