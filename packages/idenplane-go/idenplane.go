// Package idenplane provides a Go SDK for Idenplane server-side authentication,
// token validation, user management, and middleware integration.
package idenplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// DefaultScopes is the default set of OAuth 2.0 scopes requested.
var DefaultScopes = []string{"openid", "profile", "email"}

// DefaultDiscoveryTTL is the default TTL for cached OIDC discovery documents.
const DefaultDiscoveryTTL = 1 * time.Hour

// DefaultHTTPTimeout is the default timeout for HTTP requests.
const DefaultHTTPTimeout = 30 * time.Second

// TokenResponse represents the raw token response from the token endpoint.
type TokenResponse struct {
	// AccessToken is the OAuth 2.0 access token.
	AccessToken string `json:"access_token"`
	// TokenType is the token type (typically "Bearer").
	TokenType string `json:"token_type"`
	// ExpiresIn is the number of seconds until the token expires.
	ExpiresIn int `json:"expires_in"`
	// RefreshToken is the OAuth 2.0 refresh token (optional).
	RefreshToken string `json:"refresh_token,omitempty"`
	// IDToken is the OpenID Connect ID token (optional).
	IDToken string `json:"id_token,omitempty"`
	// Scope is the granted scope string (optional).
	Scope string `json:"scope,omitempty"`
}

// User is the resolved shape of a user as exposed by the SDK. It covers both
// admin API user records (ID, Username, FirstName, ...) and OIDC userinfo
// claims for the same subject.
//
// CreatedAt and UpdatedAt are ISO 8601 strings (e.g. "2026-05-22T08:30:00.000Z")
// because Prisma serializes DateTime columns as ISO strings on the wire — not
// Unix-epoch integers.
type User struct {
	ID            string              `json:"id,omitempty"`
	Username      string              `json:"username,omitempty"`
	Enabled       bool                `json:"enabled,omitempty"`
	EmailVerified bool                `json:"emailVerified,omitempty"`
	Email         string              `json:"email,omitempty"`
	FirstName     string              `json:"firstName,omitempty"`
	LastName      string              `json:"lastName,omitempty"`
	Groups        []string            `json:"groups,omitempty"`
	Attributes    map[string][]string `json:"attributes,omitempty"`
	CreatedAt     string              `json:"createdAt,omitempty"`
	UpdatedAt     string              `json:"updatedAt,omitempty"`
}

// OIDCConfiguration is an alias for OpenIDConfiguration for API compatibility.
// The discovery document is typically fetched from {serverUrl}/realms/{realm}/.well-known/openid-configuration.
// See [OpenIDConfiguration] in discovery.go for the full type definition.
type OIDCConfiguration = OpenIDConfiguration

// Config holds the configuration for an Idenplane client.
type Config struct {
	// ServerURL is the base URL of the Idenplane server (e.g., "https://auth.example.com").
	ServerURL string

	// Realm is the realm name to authenticate against.
	Realm string

	// ClientID is the OAuth 2.0 client ID (must be a confidential or public client in Idenplane).
	ClientID string

	// ClientSecret is the client secret for confidential clients. Optional for public clients.
	ClientSecret string

	// AdminToken is an admin JWT from POST /admin/auth/login. It is sent as
	// Bearer on admin API calls when AdminAPIKey is unset.
	AdminToken string

	// AdminAPIKey is the key sent in x-admin-api-key on admin API calls.
	AdminAPIKey string

	// Scopes is the OAuth 2.0 scopes to request (default: ["openid", "profile", "email"]).
	Scopes []string

	// HTTPClient is the HTTP client to use. If nil, a default client is used.
	HTTPClient *http.Client

	// DiscoveryTTL is the TTL for cached OIDC discovery documents. Default: 1 hour.
	DiscoveryTTL time.Duration

	// HTTPTimeout is the timeout for HTTP requests. Default: 30 seconds.
	HTTPTimeout time.Duration

	// AllowInsecureHTTP permits ServerURL to use "http://" for a non-loopback
	// host (default: false). Loopback hosts (localhost, 127.0.0.1, ::1) are
	// always permitted over "http://" since local development has no TLS to
	// offer. Anywhere else, plaintext HTTP would send admin credentials and
	// discovery responses over the wire unencrypted, so Validate rejects it
	// unless this is set.
	AllowInsecureHTTP bool
}

// Validate checks that the config has all required fields and returns an error if not.
func (c Config) Validate() error {
	c.ServerURL = strings.TrimSuffix(c.ServerURL, "/")
	if c.ServerURL == "" {
		return ErrInvalidConfig("ServerURL is required")
	}
	if c.Realm == "" {
		return ErrInvalidConfig("Realm is required")
	}
	if c.ClientID == "" {
		return ErrInvalidConfig("ClientID is required")
	}
	if err := validateServerURLScheme(c.ServerURL, c.AllowInsecureHTTP); err != nil {
		return err
	}
	return nil
}

// validateServerURLScheme rejects non-HTTPS server URLs unless the host is a
// loopback address or the caller has explicitly opted into insecure HTTP.
func validateServerURLScheme(serverURL string, allowInsecureHTTP bool) error {
	u, err := url.Parse(serverURL)
	if err != nil {
		return ErrInvalidConfig(fmt.Sprintf("ServerURL is invalid: %v", err))
	}
	switch u.Scheme {
	case "https":
		return nil
	case "http":
		if allowInsecureHTTP || isLoopbackHost(u.Hostname()) {
			return nil
		}
		return ErrInvalidConfig(
			`ServerURL uses insecure "http://"; use "https://" or set AllowInsecureHTTP if this is intentional`,
		)
	default:
		return ErrInvalidConfig(fmt.Sprintf(`ServerURL must use "https://" (got %q)`, u.Scheme))
	}
}

// isLoopbackHost reports whether host is localhost or a loopback IP literal.
func isLoopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// discoveryURL returns the OIDC discovery URL for this configuration.
func (c Config) discoveryURL() string {
	return fmt.Sprintf("%s/realms/%s/.well-known/openid-configuration", c.ServerURL, c.Realm)
}

// httpClient returns the HTTP client, using the default if not set.
func (c Config) httpClient() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	timeout := c.HTTPTimeout
	if timeout <= 0 {
		timeout = DefaultHTTPTimeout
	}
	return &http.Client{Timeout: timeout}
}

// Client is the main Idenplane client for server-side operations.
type Client struct {
	config Config
	// Users exposes admin-API user management.
	Users *UserService
	// Roles exposes admin-API realm role management.
	Roles *RoleService
	// Groups exposes admin-API realm group management.
	Groups *GroupService
}

// NewClient creates a new Idenplane client with the given configuration.
// Configuration is validated lazily at request time so callers can construct
// a client in a single line without juggling errors. Use Config.Validate() up
// front if you need to fail fast.
func NewClient(config Config) *Client {
	c := &Client{config: config}
	c.Users = &UserService{client: c}
	c.Roles = &RoleService{client: c}
	c.Groups = &GroupService{client: c}
	return c
}

// NewClientWithDefaults creates a new Idenplane client with default values for optional fields.
func NewClientWithDefaults(serverURL, realm, clientID string) *Client {
	return NewClient(Config{
		ServerURL:    serverURL,
		Realm:        realm,
		ClientID:     clientID,
		DiscoveryTTL: DefaultDiscoveryTTL,
		HTTPTimeout:  DefaultHTTPTimeout,
	})
}

// Config returns a copy of the client's configuration.
func (c *Client) Config() Config {
	return c.config
}

// authHeader returns the Authorization header value for admin API calls.
// Returns the empty string when no AdminToken is configured so callers can
// skip setting the header.
func (c *Client) authHeader() string {
	if c.config.AdminToken == "" {
		return ""
	}
	return "Bearer " + c.config.AdminToken
}

// doRequest builds, authenticates, and dispatches an admin API request.
// When body is non-nil it is JSON-encoded and the Content-Type header set.
// Admin calls use the configured API key or Bearer admin JWT.
// If notFound is provided, it supplies the error for a 404 response.
//
// This is shared by UserService, RoleService, and GroupService, all of which
// speak the same admin-API conventions.
func (c *Client) doRequest(ctx context.Context, operation, method, path string, body any, notFound *Error) (*http.Response, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, ErrServerError("marshal request body: " + err.Error())
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, path, reader)
	if err != nil {
		return nil, ErrNetworkError("build request", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	client := c.config.httpClient()
	if c.config.AdminAPIKey != "" {
		req.Header.Set("x-admin-api-key", c.config.AdminAPIKey)
		// Go forwards custom headers on redirects, including to other hosts.
		withoutRedirects := *client
		withoutRedirects.CheckRedirect = func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}
		client = &withoutRedirects
	} else if auth := c.authHeader(); auth != "" {
		req.Header.Set("Authorization", auth)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, requestError(ctx, "request failed", err)
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp, nil
	}
	defer resp.Body.Close()

	failure := ErrServerError(fmt.Sprintf("%s: status %d", operation, resp.StatusCode))
	switch resp.StatusCode {
	case http.StatusUnauthorized:
		failure.Code = ErrCodeNotAuthenticated
	case http.StatusForbidden:
		failure.Code = ErrCodeForbidden
	case http.StatusNotFound:
		if notFound != nil {
			failure = notFound
		}
	}
	if detail := adminErrorDetail(resp.Body); detail != "" {
		failure.Message += ": " + detail
	}
	return nil, failure
}

func adminErrorDetail(body io.Reader) string {
	raw, err := io.ReadAll(io.LimitReader(body, 64<<10))
	if err != nil {
		return ""
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}

	var details []string
	for _, field := range []string{"message", "error", "error_description"} {
		values, ok := payload[field].([]any)
		if !ok {
			values = []any{payload[field]}
		}
		for _, value := range values {
			if detail, ok := value.(string); ok {
				if detail = strings.TrimSpace(detail); detail != "" {
					details = append(details, detail)
				}
			}
		}
	}
	return strings.Join(details, ", ")
}

// Error is the base error type for Idenplane errors.
type Error struct {
	// Code is the error code.
	Code ErrorCode
	// Message is the human-readable error message.
	Message string
	// Cause is the underlying error, if any.
	Cause error

	// callerContextDone records that the caller's context was already
	// cancelled or past its deadline when the request failed, so retrying
	// with that context cannot succeed.
	callerContextDone bool
}

// ErrorCode represents an Idenplane error code.
type ErrorCode string

// Error codes.
const (
	ErrCodeInvalidConfig    ErrorCode = "invalid_config"
	ErrCodeNotAuthenticated ErrorCode = "not_authenticated"
	ErrCodeForbidden        ErrorCode = "forbidden"
	ErrCodeTokenExpired     ErrorCode = "token_expired"
	ErrCodeServerError      ErrorCode = "server_error"
	ErrCodeNetworkError     ErrorCode = "network_error"
	ErrCodeDiscoveryFailed  ErrorCode = "discovery_failed"
	ErrCodeJWTError         ErrorCode = "jwt_error"
	ErrCodeUserNotFound     ErrorCode = "user_not_found"
	ErrCodeInvalidToken     ErrorCode = "invalid_token"
	ErrCodeRoleNotFound     ErrorCode = "role_not_found"
	ErrCodeGroupNotFound    ErrorCode = "group_not_found"
)

// Error returns the error message.
func (e *Error) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %s (%v)", e.Code, e.Message, e.Cause)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// Unwrap returns the underlying error, if any.
func (e *Error) Unwrap() error {
	return e.Cause
}

// Is reports whether this error matches the target error.
func (e *Error) Is(target error) bool {
	if t, ok := target.(*Error); ok {
		return e.Code == t.Code
	}
	return false
}

// ErrInvalidConfig creates an invalid configuration error.
func ErrInvalidConfig(message string) *Error {
	return &Error{Code: ErrCodeInvalidConfig, Message: message}
}

// ErrNotAuthenticated creates a not authenticated error.
func ErrNotAuthenticated() *Error {
	return &Error{Code: ErrCodeNotAuthenticated, Message: "User is not authenticated"}
}

// ErrTokenExpired creates a token expired error.
func ErrTokenExpired() *Error {
	return &Error{Code: ErrCodeTokenExpired, Message: "Access token has expired"}
}

// ErrServerError creates a server error.
func ErrServerError(message string) *Error {
	return &Error{Code: ErrCodeServerError, Message: message}
}

// ErrNetworkError creates a network error.
func ErrNetworkError(message string, cause error) *Error {
	return &Error{Code: ErrCodeNetworkError, Message: message, Cause: cause}
}

// ErrDiscoveryFailed creates a discovery failed error.
func ErrDiscoveryFailed(message string) *Error {
	return &Error{Code: ErrCodeDiscoveryFailed, Message: message}
}

// ErrJWTError creates a JWT error.
func ErrJWTError(message string) *Error {
	return &Error{Code: ErrCodeJWTError, Message: message}
}

// ErrUserNotFound creates a user not found error.
func ErrUserNotFound(userID string) *Error {
	return &Error{Code: ErrCodeUserNotFound, Message: fmt.Sprintf("User not found: %s", userID)}
}

// ErrInvalidToken creates an invalid token error.
func ErrInvalidToken(message string) *Error {
	return &Error{Code: ErrCodeInvalidToken, Message: message}
}

// ErrRoleNotFound creates a role not found error.
func ErrRoleNotFound(name string) *Error {
	return &Error{Code: ErrCodeRoleNotFound, Message: fmt.Sprintf("Role not found: %s", name)}
}

// ErrGroupNotFound creates a group not found error.
func ErrGroupNotFound(id string) *Error {
	return &Error{Code: ErrCodeGroupNotFound, Message: fmt.Sprintf("Group not found: %s", id)}
}

// requestError wraps a failure to send a request or read its response. If
// the caller's context is already done, the failure is the caller's doing
// (cancellation or their deadline), not the network's, and the error is
// marked as not retryable.
func requestError(ctx context.Context, message string, cause error) *Error {
	e := ErrNetworkError(message, cause)
	if ctx != nil && ctx.Err() != nil {
		e.callerContextDone = true
	}
	return e
}

// payloadError reports a response body that could not be decoded. A body cut
// short because the caller's context ended is reported like requestError;
// anything else is a server error, as before.
func payloadError(ctx context.Context, message string, cause error) *Error {
	if ctx != nil && ctx.Err() != nil {
		return requestError(ctx, message, cause)
	}
	return ErrServerError(message + ": " + cause.Error())
}

// IsRetryable reports whether retrying the operation may succeed: network
// errors and server errors are retryable.
//
// It returns false when the failure was caused by the caller's own context:
// context.Canceled, or context.DeadlineExceeded of the context passed to the
// SDK call. Retrying with the same context would fail again, and a cancelled
// operation was not meant to continue. A timeout of the HTTP client itself
// (http.Client.Timeout) is still a retryable network error.
//
// For an error that did not come from this SDK, IsRetryable returns false for
// context.Canceled and context.DeadlineExceeded and true otherwise.
func IsRetryable(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) {
		return false
	}
	var idenplaneErr *Error
	if errors.As(err, &idenplaneErr) {
		if idenplaneErr.callerContextDone {
			return false
		}
		return idenplaneErr.Code == ErrCodeNetworkError || idenplaneErr.Code == ErrCodeServerError
	}
	return !errors.Is(err, context.DeadlineExceeded)
}
