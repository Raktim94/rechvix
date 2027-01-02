// Package mcphttp serves MCP over Streamable HTTP at /mcp, so an AI client on any device can use Rechvix with nothing
// installed: just the address and an API key.
//
// Every tool is an in-process call to the REST API with the caller's own Authorization header, so API-key scopes, the
// user's permissions, validation and the audit log apply exactly as they do to any other client. There is no delete or
// cancel tool.
package mcphttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"rechvix/internal/platform/database"
	"rechvix/internal/platform/version"
)

const maxBody = 1 << 20

// NewHandler serves MCP, dispatching tool calls to api (the server's own router).
func NewHandler(api http.Handler, pool *database.Pool) http.Handler {
	tools := allTools()
	inner := mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		c := &client{api: api, pool: pool, in: r}
		s := mcp.NewServer(&mcp.Implementation{Name: "rechvix", Version: version.Version}, nil)
		for _, t := range tools {
			s.AddTool(t.definition(), t.handler(c))
		}
		return s
	}, &mcp.StreamableHTTPOptions{
		Stateless:    true,
		JSONResponse: true,
		// A Bearer key is required below, which a DNS-rebinding page cannot supply. Without this a reverse proxy on the
		// same machine (public Host, loopback connection) would be refused.
		DisableLocalhostProtection: true,
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// API key only: a session cookie is never accepted here, so another website cannot act as a signed-in user.
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
			w.Header().Set("WWW-Authenticate", `Bearer realm="rechvix"`)
			http.Error(w, "An API key is required: Authorization: Bearer <key>", http.StatusUnauthorized)
			return
		}
		c := &client{api: api, pool: pool, in: r}
		if _, err := c.get(r.Context(), "/me", nil); err != nil {
			var apiErr *apiError
			if errors.As(err, &apiErr) {
				http.Error(w, apiErr.body, apiErr.status)
				return
			}
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		inner.ServeHTTP(w, r)
	})
}

// client calls the REST API on behalf of one MCP request.
type client struct {
	api  http.Handler
	pool *database.Pool
	in   *http.Request
}

type apiError struct {
	status int
	body   string
}

func (e *apiError) Error() string { return fmt.Sprintf("Rechvix answered %d: %s", e.status, e.body) }

type recorder struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (r *recorder) Header() http.Header { return r.header }
func (r *recorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
}
func (r *recorder) Write(b []byte) (int, error) {
	r.WriteHeader(http.StatusOK)
	return r.body.Write(b)
}

func (c *client) do(ctx context.Context, method, path string, body any) ([]byte, error) {
	var reader io.Reader = http.NoBody
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	// Drop chi's routing state for /mcp, or the router would reuse it for the inner request.
	ctx = context.WithValue(ctx, chi.RouteCtxKey, (*chi.Context)(nil))
	req, err := http.NewRequestWithContext(ctx, method, "/api/v1"+path, reader)
	if err != nil {
		return nil, err
	}
	req.Host, req.RemoteAddr = c.in.Host, c.in.RemoteAddr
	req.Header.Set("Authorization", c.in.Header.Get("Authorization"))
	req.Header.Set("User-Agent", "rechvix-mcp "+c.in.UserAgent())
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := &recorder{header: http.Header{}}
	c.api.ServeHTTP(rec, req)
	if rec.status >= 300 {
		return nil, &apiError{status: rec.status, body: strings.TrimSpace(rec.body.String())}
	}
	return rec.body.Bytes(), nil
}

func (c *client) get(ctx context.Context, path string, out any) ([]byte, error) {
	return c.decode(ctx, http.MethodGet, path, nil, out)
}

func (c *client) post(ctx context.Context, path string, body, out any) ([]byte, error) {
	return c.decode(ctx, http.MethodPost, path, body, out)
}

func (c *client) decode(ctx context.Context, method, path string, body, out any) ([]byte, error) {
	raw, err := c.do(ctx, method, path, body)
	if err != nil || out == nil {
		return raw, err
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return nil, fmt.Errorf("mcp: reading the response of %s %s: %w", method, path, err)
	}
	return raw, nil
}
