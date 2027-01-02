package mcphttp

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestHandlerNeedsAValidKeyAndDispatchesThroughTheRouter(t *testing.T) {
	router := chi.NewRouter()
	router.Route("/api/v1", func(r chi.Router) {
		r.Get("/me", func(w http.ResponseWriter, req *http.Request) {
			if req.Header.Get("Authorization") != "Bearer good" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{}`))
		})
		r.Get("/contacts/parties/{id}", func(w http.ResponseWriter, req *http.Request) {
			_, _ = w.Write([]byte("party " + chi.URLParam(req, "id")))
		})
	})
	router.Handle("/mcp", NewHandler(router, nil))

	call := func(auth, cookie, body string) (int, string) {
		req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "bp_session", Value: cookie})
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}
	list := `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`
	for name, got := range map[string]int{
		"no key":         first(call("", "", list)),
		"session cookie": first(call("", "a-session", list)),
		"wrong key":      first(call("Bearer bad", "", list)),
	} {
		if got != http.StatusUnauthorized {
			t.Errorf("%s: status %d, want 401", name, got)
		}
	}
	code, body := call("Bearer good", "", list)
	if code != http.StatusOK || !strings.Contains(body, "create_invoice") || strings.Contains(body, "delete_") {
		t.Fatalf("tools/list: %d %s", code, body)
	}
	_, body = call("Bearer good", "", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_contact","arguments":{"id":"a/b"}}}`)
	if !strings.Contains(body, "party a%2Fb") {
		t.Fatalf("get_contact did not reach its route with the id escaped: %s", body)
	}
}

func first(code int, _ string) int { return code }
