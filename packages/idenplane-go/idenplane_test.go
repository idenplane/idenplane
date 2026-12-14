package idenplane

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestConfigValidateURLScheme(t *testing.T) {
	base := Config{Realm: "test", ClientID: "test-client"}

	t.Run("accepts https", func(t *testing.T) {
		c := base
		c.ServerURL = "https://auth.example.com"
		if err := c.Validate(); err != nil {
			t.Fatalf("expected no error, got %v", err)
		}
	})

	t.Run("allows http for localhost", func(t *testing.T) {
		c := base
		c.ServerURL = "http://localhost:3000"
		if err := c.Validate(); err != nil {
			t.Fatalf("expected no error, got %v", err)
		}
	})

	t.Run("allows http for loopback IP", func(t *testing.T) {
		c := base
		c.ServerURL = "http://127.0.0.1:3000"
		if err := c.Validate(); err != nil {
			t.Fatalf("expected no error, got %v", err)
		}
	})

	t.Run("rejects http for a non-loopback host", func(t *testing.T) {
		c := base
		c.ServerURL = "http://auth.example.com"
		if err := c.Validate(); err == nil {
			t.Fatal("expected an error for insecure http://, got nil")
		}
	})

	t.Run("allows http for a non-loopback host with AllowInsecureHTTP", func(t *testing.T) {
		c := base
		c.ServerURL = "http://auth.example.com"
		c.AllowInsecureHTTP = true
		if err := c.Validate(); err != nil {
			t.Fatalf("expected no error, got %v", err)
		}
	})

	t.Run("rejects a non-http(s) scheme", func(t *testing.T) {
		c := base
		c.ServerURL = "ftp://auth.example.com"
		if err := c.Validate(); err == nil {
			t.Fatal("expected an error for a non-http(s) scheme, got nil")
		}
	})
}

func TestAdminRequestErrors(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name    string
		status  int
		body    string
		request func(*Client) error
		code    ErrorCode
		message string
	}{
		{
			name:   "401 from roles",
			status: http.StatusUnauthorized,
			body:   `{"error":"invalid_token","error_description":"The admin token expired"}`,
			request: func(client *Client) error {
				_, err := client.Roles.List(ctx)
				return err
			},
			code:    ErrCodeNotAuthenticated,
			message: "list roles: status 401: invalid_token, The admin token expired",
		},
		{
			name:   "403 from groups",
			status: http.StatusForbidden,
			body:   `{"message":"Set up a second factor"}`,
			request: func(client *Client) error {
				_, err := client.Groups.Get(ctx, "group-1")
				return err
			},
			code:    ErrCodeForbidden,
			message: "get group: status 403: Set up a second factor",
		},
		{
			name:   "400 from users",
			status: http.StatusBadRequest,
			body:   `{"message":["Invalid email","Username is too short"]}`,
			request: func(client *Client) error {
				_, err := client.Users.Create(ctx, CreateUserRequest{Username: "a"})
				return err
			},
			code:    ErrCodeServerError,
			message: "create user: status 400: Invalid email, Username is too short",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tt.status)
				_, _ = io.WriteString(w, tt.body)
			}))
			defer server.Close()

			client := NewClient(Config{ServerURL: server.URL, Realm: "test", ClientID: "test-client"})
			err := tt.request(client)
			var sdkErr *Error
			if !errors.As(err, &sdkErr) {
				t.Fatalf("expected an SDK error, got %v", err)
			}
			if sdkErr.Code != tt.code || sdkErr.Message != tt.message {
				t.Errorf("got %v, want %s: %s", sdkErr, tt.code, tt.message)
			}
		})
	}
}
