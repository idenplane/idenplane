// Package client provides HTTP client functionality for Idenplane API communication
package client

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// HTTPClient is the Idenplane API HTTP client
type HTTPClient struct {
	serverURL string
	apiKey    string
	headers   map[string]string
	client    *http.Client
	// retryScale shortens rate-limit waits in tests; 0 means real time.
	retryScale float64
}

// HTTPClientConfig contains configuration for creating an HTTP client
type HTTPClientConfig struct {
	ServerURL string
	APIKey    string
	Timeout   time.Duration
}

// NewHTTPClient creates a new HTTP client for Idenplane API communication
func NewHTTPClient(config HTTPClientConfig) *HTTPClient {
	// Remove trailing slash from server URL
	serverURL := config.ServerURL
	if len(serverURL) > 0 && serverURL[len(serverURL)-1] == '/' {
		serverURL = serverURL[:len(serverURL)-1]
	}

	// Default timeout
	timeout := config.Timeout
	if timeout == 0 {
		timeout = 30 * time.Second
	}

	headers := map[string]string{
		"Content-Type": "application/json",
	}

	// Add API key authentication
	if config.APIKey != "" {
		headers["x-admin-api-key"] = config.APIKey
	}

	return &HTTPClient{
		serverURL: serverURL,
		apiKey:    config.APIKey,
		headers:   headers,
		client: &http.Client{
			Timeout: timeout,
		},
	}
}

// buildURL constructs a full URL from a path
func (c *HTTPClient) buildURL(path string) string {
	return c.serverURL + path
}

// buildURLWithQuery constructs a full URL from a path and query parameters
func (c *HTTPClient) buildURLWithQuery(path string, query map[string]string) (string, error) {
	fullURL := c.buildURL(path)

	if len(query) > 0 {
		params := url.Values{}
		for k, v := range query {
			if v != "" {
				params.Set(k, v)
			}
		}
		if len(params) > 0 {
			fullURL = fullURL + "?" + params.Encode()
		}
	}

	return fullURL, nil
}

// doRequest performs an HTTP request and returns the response body
func (c *HTTPClient) doRequest(ctx context.Context, method, url string, body interface{}) ([]byte, int, error) {
	var reqBody []byte
	if body != nil {
		var err error
		reqBody, err = json.Marshal(body)
		if err != nil {
			return nil, 0, fmt.Errorf("failed to marshal request body: %w", err)
		}
	}

	// The admin API is rate limited: on 429, wait (Retry-After, else 1s,
	// 2s, 4s, ...) and try again, so a large apply slows down instead of failing.
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(reqBody))
		if err != nil {
			return nil, 0, fmt.Errorf("failed to create request: %w", err)
		}
		for k, v := range c.headers {
			req.Header.Set(k, v)
		}

		resp, err := c.client.Do(req)
		if err != nil {
			return nil, 0, fmt.Errorf("request failed: %w", err)
		}
		respBody, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil {
			return nil, resp.StatusCode, fmt.Errorf("failed to read response body: %w", err)
		}

		if resp.StatusCode != http.StatusTooManyRequests || attempt >= maxRateLimitRetries {
			return respBody, resp.StatusCode, nil
		}
		wait := time.Duration(1<<attempt) * time.Second
		if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s > 0 {
			wait = time.Duration(s) * time.Second
		}
		if wait > maxRateLimitWait {
			wait = maxRateLimitWait
		}
		select {
		case <-ctx.Done():
			return nil, 0, ctx.Err()
		case <-time.After(c.retryWait(wait)):
		}
	}
}

const (
	maxRateLimitRetries = 6
	maxRateLimitWait    = 60 * time.Second
)

// retryWait is how long to wait before a retry (tests shorten it).
func (c *HTTPClient) retryWait(d time.Duration) time.Duration {
	if c.retryScale > 0 {
		return time.Duration(float64(d) * c.retryScale)
	}
	return d
}

// handleError converts an error response into a Go error
func (c *HTTPClient) handleError(respBody []byte, statusCode int) error {
	if statusCode >= 200 && statusCode < 300 {
		return nil
	}

	// The server answers {"message": "..."} or, for a failed validation,
	// {"message": ["...", "..."]}: show every message.
	var errResp ErrorResponse
	if len(respBody) > 0 && json.Unmarshal(respBody, &errResp) == nil {
		var one string
		var many []string
		switch {
		case json.Unmarshal(errResp.Message, &one) == nil && one != "":
			return fmt.Errorf("error %d: %s", statusCode, one)
		case json.Unmarshal(errResp.Message, &many) == nil && len(many) > 0:
			return fmt.Errorf("error %d: %s", statusCode, strings.Join(many, "; "))
		case errResp.Error != "":
			return fmt.Errorf("error %d: %s", statusCode, errResp.Error)
		}
	}

	return fmt.Errorf("error %d: %s", statusCode, http.StatusText(statusCode))
}

// ErrorResponse represents an API error response. Message is a string or a
// list of strings.
type ErrorResponse struct {
	Message json.RawMessage `json:"message"`
	Error   string          `json:"error"`
}

// Get performs a GET request
func (c *HTTPClient) Get(ctx context.Context, path string, query map[string]string) ([]byte, error) {
	fullURL, err := c.buildURLWithQuery(path, query)
	if err != nil {
		return nil, err
	}

	respBody, statusCode, err := c.doRequest(ctx, http.MethodGet, fullURL, nil)
	if err != nil {
		return nil, err
	}

	if err := c.handleError(respBody, statusCode); err != nil {
		return nil, err
	}

	return respBody, nil
}

// GetJSON performs a GET request and unmarshals the response into dest
func (c *HTTPClient) GetJSON(ctx context.Context, path string, query map[string]string, dest interface{}) error {
	respBody, err := c.Get(ctx, path, query)
	if err != nil {
		return err
	}

	if len(respBody) > 0 {
		if err := json.Unmarshal(respBody, dest); err != nil {
			return fmt.Errorf("failed to unmarshal response: %w", err)
		}
	}

	return nil
}

// Post performs a POST request
func (c *HTTPClient) Post(ctx context.Context, path string, body interface{}, query map[string]string) ([]byte, error) {
	fullURL, err := c.buildURLWithQuery(path, query)
	if err != nil {
		return nil, err
	}

	respBody, statusCode, err := c.doRequest(ctx, http.MethodPost, fullURL, body)
	if err != nil {
		return nil, err
	}

	if err := c.handleError(respBody, statusCode); err != nil {
		return nil, err
	}

	return respBody, nil
}

// PostJSON performs a POST request and unmarshals the response into dest
func (c *HTTPClient) PostJSON(ctx context.Context, path string, body interface{}, query map[string]string, dest interface{}) error {
	respBody, err := c.Post(ctx, path, body, query)
	if err != nil {
		return err
	}

	if len(respBody) > 0 && dest != nil {
		if err := json.Unmarshal(respBody, dest); err != nil {
			return fmt.Errorf("failed to unmarshal response: %w", err)
		}
	}

	return nil
}

// Put performs a PUT request
func (c *HTTPClient) Put(ctx context.Context, path string, body interface{}) ([]byte, error) {
	fullURL := c.buildURL(path)

	respBody, statusCode, err := c.doRequest(ctx, http.MethodPut, fullURL, body)
	if err != nil {
		return nil, err
	}

	if err := c.handleError(respBody, statusCode); err != nil {
		return nil, err
	}

	return respBody, nil
}

// PutJSON performs a PUT request and unmarshals the response into dest
func (c *HTTPClient) PutJSON(ctx context.Context, path string, body interface{}, dest interface{}) error {
	respBody, err := c.Put(ctx, path, body)
	if err != nil {
		return err
	}

	if len(respBody) > 0 && dest != nil {
		if err := json.Unmarshal(respBody, dest); err != nil {
			return fmt.Errorf("failed to unmarshal response: %w", err)
		}
	}

	return nil
}

// Delete performs a DELETE request
func (c *HTTPClient) Delete(ctx context.Context, path string, body interface{}) ([]byte, error) {
	fullURL := c.buildURL(path)

	respBody, statusCode, err := c.doRequest(ctx, http.MethodDelete, fullURL, body)
	if err != nil {
		return nil, err
	}

	if err := c.handleError(respBody, statusCode); err != nil {
		return nil, err
	}

	return respBody, nil
}

// DeleteJSON performs a DELETE request and unmarshals the response into dest
func (c *HTTPClient) DeleteJSON(ctx context.Context, path string, body interface{}, dest interface{}) error {
	respBody, err := c.Delete(ctx, path, body)
	if err != nil {
		return err
	}

	if len(respBody) > 0 && dest != nil {
		if err := json.Unmarshal(respBody, dest); err != nil {
			return fmt.Errorf("failed to unmarshal response: %w", err)
		}
	}

	return nil
}
