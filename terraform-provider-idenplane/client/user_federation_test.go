// Package client provides HTTP client functionality for Idenplane API communication
package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestUserFederationsClient_CreateUserFederation(t *testing.T) {
	expectedFed := UserFederation{
		ID:           "fed-123",
		Name:         "test-ldap",
		ProviderType:  "ldap",
		Enabled:      true,
		Priority:     0,
		ConnectionURL: "ldap://localhost:389",
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST method, got %s", r.Method)
		}
		if r.URL.Path != "/admin/realms/test-realm/user-federation" {
			t.Errorf("expected path /admin/realms/test-realm/user-federation, got %s", r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(expectedFed)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	req := CreateUserFederationRequest{
		Name:          "test-ldap",
		ProviderType:  "ldap",
		ConnectionURL: "ldap://localhost:389",
	}

	fed, err := fedsClient.CreateUserFederation(context.Background(), "test-realm", req)
	if err != nil {
		t.Fatalf("failed to create user federation: %v", err)
	}

	if fed.ID != expectedFed.ID {
		t.Errorf("expected federation ID %s, got %s", expectedFed.ID, fed.ID)
	}
	if fed.Name != expectedFed.Name {
		t.Errorf("expected federation name %s, got %s", expectedFed.Name, fed.Name)
	}
}

func TestUserFederationsClient_ListUserFederations(t *testing.T) {
	expectedFeds := []UserFederation{
		{ID: "fed-1", Name: "ldap-1"},
		{ID: "fed-2", Name: "ldap-2"},
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("expected GET method, got %s", r.Method)
		}
		if r.URL.Path != "/admin/realms/test-realm/user-federation" {
			t.Errorf("expected path /admin/realms/test-realm/user-federation, got %s", r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(expectedFeds)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	feds, err := fedsClient.ListUserFederations(context.Background(), "test-realm")
	if err != nil {
		t.Fatalf("failed to list user federations: %v", err)
	}

	if len(feds) != len(expectedFeds) {
		t.Errorf("expected %d federations, got %d", len(expectedFeds), len(feds))
	}
}

func TestUserFederationsClient_GetUserFederation(t *testing.T) {
	federationID := "fed-123"
	expectedFed := UserFederation{
		ID:   federationID,
		Name: "test-ldap",
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("expected GET method, got %s", r.Method)
		}
		expectedPath := "/admin/realms/test-realm/user-federation/" + federationID
		if r.URL.Path != expectedPath {
			t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(expectedFed)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	fed, err := fedsClient.GetUserFederation(context.Background(), "test-realm", federationID)
	if err != nil {
		t.Fatalf("failed to get user federation: %v", err)
	}

	if fed.ID != expectedFed.ID {
		t.Errorf("expected federation ID %s, got %s", expectedFed.ID, fed.ID)
	}
}

func TestUserFederationsClient_UpdateUserFederation(t *testing.T) {
	federationID := "fed-123"
	expectedFed := UserFederation{
		ID:   federationID,
		Name: "Updated LDAP",
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut {
			t.Errorf("expected PUT method, got %s", r.Method)
		}
		expectedPath := "/admin/realms/test-realm/user-federation/" + federationID
		if r.URL.Path != expectedPath {
			t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(expectedFed)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	req := UpdateUserFederationRequest{
		Name: "Updated LDAP",
	}

	fed, err := fedsClient.UpdateUserFederation(context.Background(), "test-realm", federationID, req)
	if err != nil {
		t.Fatalf("failed to update user federation: %v", err)
	}

	if fed.Name != expectedFed.Name {
		t.Errorf("expected name %s, got %s", expectedFed.Name, fed.Name)
	}
}

func TestUserFederationsClient_DeleteUserFederation(t *testing.T) {
	federationID := "fed-123"

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			t.Errorf("expected DELETE method, got %s", r.Method)
		}
		expectedPath := "/admin/realms/test-realm/user-federation/" + federationID
		if r.URL.Path != expectedPath {
			t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
		}

		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	err = fedsClient.DeleteUserFederation(context.Background(), "test-realm", federationID)
	if err != nil {
		t.Fatalf("failed to delete user federation: %v", err)
	}
}

func TestUserFederationsClient_TestConnection(t *testing.T) {
	federationID := "fed-123"
	expectedResult := TestConnectionResponse{
		Success: true,
		Message: "Connection successful",
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST method, got %s", r.Method)
		}
		expectedPath := "/admin/realms/test-realm/user-federation/" + federationID + "/test-connection"
		if r.URL.Path != expectedPath {
			t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(expectedResult)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	result, err := fedsClient.TestConnection(context.Background(), "test-realm", federationID)
	if err != nil {
		t.Fatalf("failed to test connection: %v", err)
	}

	if !result.Success {
		t.Errorf("expected success to be true")
	}
}

func TestUserFederationsClient_SyncUsers(t *testing.T) {
	federationID := "fed-123"
	expectedResult := SyncUsersResponse{
		Synced:  10,
		Total:   100,
		Message: "Sync complete",
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST method, got %s", r.Method)
		}
		expectedPath := "/admin/realms/test-realm/user-federation/" + federationID + "/sync"
		if r.URL.Path != expectedPath {
			t.Errorf("expected path %s, got %s", expectedPath, r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(expectedResult)
	}))
	defer server.Close()

	client, err := DefaultClient(server.URL, "test-api-key")
	if err != nil {
		t.Fatalf("failed to create client: %v", err)
	}

	fedsClient := NewUserFederationsClient(client)
	result, err := fedsClient.SyncUsers(context.Background(), "test-realm", federationID)
	if err != nil {
		t.Fatalf("failed to sync users: %v", err)
	}

	if result.Synced != expectedResult.Synced {
		t.Errorf("expected synced %d, got %d", expectedResult.Synced, result.Synced)
	}
}

