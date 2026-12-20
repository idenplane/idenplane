package idenplane

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// CreateUserRequest is the payload for creating a user via the admin API.
// Set custom attributes after creation with [UserService.SetAttributes].
type CreateUserRequest struct {
	Username  string `json:"username"`
	Email     string `json:"email,omitempty"`
	FirstName string `json:"firstName,omitempty"`
	LastName  string `json:"lastName,omitempty"`
	Enabled   bool   `json:"enabled"`
}

// UpdateUserRequest is the payload for partial user updates. All fields are optional.
// Use [UserService.SetAttributes] to change custom attributes separately.
type UpdateUserRequest struct {
	Email     *string `json:"email,omitempty"`
	FirstName *string `json:"firstName,omitempty"`
	LastName  *string `json:"lastName,omitempty"`
	Enabled   *bool   `json:"enabled,omitempty"`
}

// ListUsersParams holds optional filters and pagination for User.List.
//
// Page is 1-based and Limit (the page size) defaults to 20, the server's
// default. List sends them as the admin API's first/max:
// first = (Page - 1) * Limit, max = Limit.
type ListUsersParams struct {
	Username  string
	Email     string
	FirstName string
	LastName  string
	Search    string
	Page      int
	Limit     int
}

// UserRepresentation is the wire representation of a user from the admin API.
// CreatedAt and UpdatedAt are ISO 8601 strings; Prisma serializes DateTime
// columns to ISO strings rather than Unix-epoch integers.
type UserRepresentation struct {
	ID            string   `json:"id"`
	CreatedAt     string   `json:"createdAt"`
	UpdatedAt     string   `json:"updatedAt"`
	Username      string   `json:"username"`
	Enabled       bool     `json:"enabled"`
	EmailVerified bool     `json:"emailVerified"`
	Email         string   `json:"email"`
	FirstName     string   `json:"firstName"`
	LastName      string   `json:"lastName"`
	Groups        []string `json:"groups,omitempty"`
}

func (r *UserRepresentation) toUser() *User {
	return &User{
		ID:            r.ID,
		Username:      r.Username,
		Enabled:       r.Enabled,
		EmailVerified: r.EmailVerified,
		Email:         r.Email,
		FirstName:     r.FirstName,
		LastName:      r.LastName,
		Groups:        r.Groups,
		CreatedAt:     r.CreatedAt,
		UpdatedAt:     r.UpdatedAt,
	}
}

// UserAttribute is a stored string value and its realm definition metadata.
type UserAttribute struct {
	AttributeID string `json:"attributeId"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Type        string `json:"type"`
	Value       string `json:"value"`
}

// UserService exposes admin operations on the realm's users endpoint.
type UserService struct {
	client *Client
}

// extractUserID parses the trailing path segment from a Location header.
func extractUserID(location string) string {
	if location == "" {
		return ""
	}
	location = strings.TrimRight(location, "/")
	if idx := strings.LastIndex(location, "/"); idx >= 0 {
		return location[idx+1:]
	}
	return location
}

func (us *UserService) usersURL() string {
	return fmt.Sprintf("%s/admin/realms/%s/users", strings.TrimSuffix(us.client.config.ServerURL, "/"), us.client.config.Realm)
}

// Create creates a user and returns the resulting record. Idenplane's admin
// API returns 201 with a Location header containing the new user's ID; we
// follow that with a GET to populate the full record. If the POST response
// body itself already carries a full UserRepresentation (with an ID), we
// trust it and skip the follow-up GET.
func (us *UserService) Create(ctx context.Context, req CreateUserRequest) (*User, error) {
	if req.Username == "" {
		return nil, ErrInvalidConfig("Username is required")
	}
	resp, err := us.client.doRequest(ctx, "create user", http.MethodPost, us.usersURL(), req, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var locationID string
	if loc := resp.Header.Get("Location"); loc != "" {
		locationID = extractUserID(loc)
	}

	rawBody, _ := io.ReadAll(resp.Body)
	var rep UserRepresentation
	if len(rawBody) > 0 {
		_ = json.Unmarshal(rawBody, &rep)
	}

	// Prefer the server's POST body when it already contains a full record.
	if locationID == "" && rep.ID != "" {
		return rep.toUser(), nil
	}

	id := locationID
	if id == "" {
		id = rep.ID
	}
	if id == "" {
		return nil, ErrServerError("create user: no ID returned")
	}

	user, err := us.Get(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("user created (id=%s) but fetch failed: %w", id, err)
	}
	return user, nil
}

// Get fetches a single user by ID.
func (us *UserService) Get(ctx context.Context, id string) (*User, error) {
	resp, err := us.client.doRequest(ctx, "get user", http.MethodGet, us.usersURL()+"/"+url.PathEscape(id), nil, ErrUserNotFound(id))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var rep UserRepresentation
	if err := json.NewDecoder(resp.Body).Decode(&rep); err != nil {
		return nil, payloadError(ctx, "invalid user payload", err)
	}
	return rep.toUser(), nil
}

// GetAttributes returns the user's stored custom attributes in realm display order.
func (us *UserService) GetAttributes(ctx context.Context, userID string) ([]UserAttribute, error) {
	return us.userAttributes(ctx, userID, http.MethodGet, nil)
}

// SetAttributes sets string values by name and returns all stored attributes.
// The realm must already define each name. Omitted attributes keep their values.
func (us *UserService) SetAttributes(ctx context.Context, userID string, attributes map[string]string) ([]UserAttribute, error) {
	if attributes == nil {
		return nil, ErrInvalidConfig("attributes must be a non-nil map")
	}
	return us.userAttributes(ctx, userID, http.MethodPut, map[string]any{"attributes": attributes})
}

func (us *UserService) userAttributes(ctx context.Context, userID, method string, body any) ([]UserAttribute, error) {
	if userID == "" {
		return nil, ErrInvalidConfig("userID is required")
	}
	path := us.usersURL() + "/" + url.PathEscape(userID) + "/attributes"
	resp, err := us.client.doRequest(ctx, "user attributes", method, path, body, ErrUserNotFound(userID))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, requestError(ctx, "read user attributes", err)
	}
	// All five strings are required. A stored value may legitimately be empty,
	// so distinguish it from a missing or null field during decoding.
	var records []struct {
		AttributeID *string `json:"attributeId"`
		Name        *string `json:"name"`
		DisplayName *string `json:"displayName"`
		Type        *string `json:"type"`
		Value       *string `json:"value"`
	}
	if err := json.Unmarshal(raw, &records); err != nil {
		return nil, payloadError(ctx, "invalid user attributes payload", err)
	}
	if records == nil {
		return nil, ErrServerError("invalid user attributes payload: expected a list")
	}
	attributes := make([]UserAttribute, len(records))
	for i, r := range records {
		if r.AttributeID == nil || r.Name == nil || r.DisplayName == nil || r.Type == nil || r.Value == nil {
			return nil, ErrServerError(fmt.Sprintf("invalid user attributes payload: missing or null field in record %d", i))
		}
		attributes[i] = UserAttribute{
			AttributeID: *r.AttributeID,
			Name:        *r.Name,
			DisplayName: *r.DisplayName,
			Type:        *r.Type,
			Value:       *r.Value,
		}
	}
	return attributes, nil
}

// List returns users matching the supplied filters and the count returned by the server.
func (us *UserService) List(ctx context.Context, params ListUsersParams) ([]*User, int, error) {
	u, err := url.Parse(us.usersURL())
	if err != nil {
		return nil, 0, ErrInvalidConfig("invalid users URL")
	}
	q := u.Query()
	if params.Username != "" {
		q.Set("username", params.Username)
	}
	if params.Email != "" {
		q.Set("email", params.Email)
	}
	if params.FirstName != "" {
		q.Set("firstName", params.FirstName)
	}
	if params.LastName != "" {
		q.Set("lastName", params.LastName)
	}
	if params.Search != "" {
		q.Set("search", params.Search)
	}
	// The admin API pages with first/max; Page/Limit default to the
	// server's first page of 20.
	page := max(params.Page, 1)
	limit := params.Limit
	if limit < 1 {
		limit = 20
	}
	q.Set("first", strconv.Itoa((page-1)*limit))
	q.Set("max", strconv.Itoa(limit))
	u.RawQuery = q.Encode()

	resp, err := us.client.doRequest(ctx, "list users", http.MethodGet, u.String(), nil, nil)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	// The server wraps the page in {users, total} rather than returning a
	// bare array — total reflects the full matching count across all pages,
	// not just len(users) for the page just fetched.
	var listResp struct {
		Users []UserRepresentation `json:"users"`
		Total int                  `json:"total"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&listResp); err != nil {
		return nil, 0, payloadError(ctx, "invalid list payload", err)
	}
	users := make([]*User, len(listResp.Users))
	for i := range listResp.Users {
		users[i] = listResp.Users[i].toUser()
	}
	return users, listResp.Total, nil
}

// Update applies a partial update to the user with the given ID.
func (us *UserService) Update(ctx context.Context, id string, req UpdateUserRequest) error {
	resp, err := us.client.doRequest(ctx, "update user", http.MethodPut, us.usersURL()+"/"+url.PathEscape(id), req, ErrUserNotFound(id))
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	return nil
}

// Delete removes the user with the given ID.
func (us *UserService) Delete(ctx context.Context, id string) error {
	resp, err := us.client.doRequest(ctx, "delete user", http.MethodDelete, us.usersURL()+"/"+url.PathEscape(id), nil, ErrUserNotFound(id))
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	return nil
}

// ResetPassword sets a new password for the user. If temporary is true, the
// user is required to change the password on next login.
func (us *UserService) ResetPassword(ctx context.Context, id, password string, temporary bool) error {
	body := map[string]any{
		"password":  password,
		"temporary": temporary,
	}
	resp, err := us.client.doRequest(ctx, "reset password", http.MethodPut, us.usersURL()+"/"+url.PathEscape(id)+"/reset-password", body, ErrUserNotFound(id))
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	return nil
}
