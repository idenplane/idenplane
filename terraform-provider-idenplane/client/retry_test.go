package client

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestHTTPClient_RetriesRateLimited(t *testing.T) {
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) < 3 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"name":"r"}`))
	}))
	defer server.Close()

	c, err := DefaultClient(server.URL, "k")
	if err != nil {
		t.Fatal(err)
	}
	c.retryScale = 0.001
	var out map[string]string
	if err := c.GetJSON(context.Background(), "/admin/realms/r", nil, &out); err != nil {
		t.Fatalf("want success after two 429s, got %v", err)
	}
	if calls != 3 || out["name"] != "r" {
		t.Errorf("calls=%d out=%v", calls, out)
	}
}

func TestHTTPClient_GivesUpOnRateLimit(t *testing.T) {
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"message":"Admin API key rate limit exceeded"}`))
	}))
	defer server.Close()

	c, _ := DefaultClient(server.URL, "k")
	c.retryScale = 0.001
	err := c.GetJSON(context.Background(), "/x", nil, &map[string]string{})
	if err == nil || calls != maxRateLimitRetries+1 {
		t.Errorf("want an error after %d calls, got %v after %d", maxRateLimitRetries+1, err, calls)
	}
}
