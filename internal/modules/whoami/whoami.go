// Package whoami answers "who am I signed in as?" for a website or app that holds a session cookie or an API key: the
// user, the organisation, the companies they can see, and the permissions in effect. It is read-only.
package whoami

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"rechvix/internal/platform/database"
	httpx "rechvix/internal/platform/http"
	"rechvix/internal/platform/permissions"
)

type Company struct {
	ID           uuid.UUID `json:"id"`
	LegalName    string    `json:"legal_name"`
	CountryCode  string    `json:"country_code"`
	BaseCurrency string    `json:"base_currency_code"`
}

type Me struct {
	UserID         uuid.UUID  `json:"user_id"`
	Email          string     `json:"email"`
	FullName       string     `json:"full_name"`
	MFAEnabled     bool       `json:"mfa_enabled"`
	LastLoginAt    *time.Time `json:"last_login_at,omitempty"`
	OrganisationID uuid.UUID  `json:"organisation_id"`
	Organisation   string     `json:"organisation_name"`
	Currency       string     `json:"default_currency_code"`
	Timezone       string     `json:"default_timezone"`
	Companies      []Company  `json:"companies"`
	Permissions    []string   `json:"permissions"`
	// AuthMethod is "api_key" when the caller used a Bearer key, otherwise "session".
	AuthMethod string `json:"auth_method"`
}

type Service struct {
	pool        *database.Pool
	permissions *permissions.Checker
}

func NewService(pool *database.Pool, p *permissions.Checker) *Service {
	return &Service{pool: pool, permissions: p}
}

func (s *Service) Get(ctx context.Context, principal permissions.Principal, viaKey bool) (*Me, error) {
	me := &Me{UserID: principal.UserID, OrganisationID: principal.OrganisationID, AuthMethod: "session", Companies: []Company{}}
	if viaKey {
		me.AuthMethod = "api_key"
	}
	err := s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		q := s.pool.Q(ctx)
		if err := q.QueryRow(ctx, `SELECT email, full_name, mfa_enabled, last_login_at FROM users WHERE id = $1 AND organisation_id = $2`,
			principal.UserID, principal.OrganisationID).Scan(&me.Email, &me.FullName, &me.MFAEnabled, &me.LastLoginAt); err != nil {
			return err
		}
		if err := q.QueryRow(ctx, `SELECT name, default_currency_code, default_timezone FROM organisations WHERE id = $1`,
			principal.OrganisationID).Scan(&me.Organisation, &me.Currency, &me.Timezone); err != nil {
			return err
		}
		rows, err := q.Query(ctx, `SELECT id, legal_name, country_code, base_currency_code FROM legal_entities
			WHERE organisation_id = $1 AND status = 'ACTIVE' ORDER BY legal_name`, principal.OrganisationID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c Company
			if err := rows.Scan(&c.ID, &c.LegalName, &c.CountryCode, &c.BaseCurrency); err != nil {
				return err
			}
			me.Companies = append(me.Companies, c)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	if me.Permissions, err = s.permissions.EffectivePermissions(ctx, principal); err != nil {
		return nil, err
	}
	return me, nil
}

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

func (h *Handlers) Mount(r chi.Router) { r.Get("/me", h.me) }

func (h *Handlers) me(w http.ResponseWriter, r *http.Request) {
	p, ok := httpx.PrincipalFromContext(r.Context())
	if !ok {
		httpx.WriteError(w, r, httpx.NewUnauthorized("UNAUTHENTICATED", "Sign in required."))
		return
	}
	viaKey := len(r.Header.Get("Authorization")) > 0
	out, err := h.svc.Get(r.Context(), p, viaKey)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, http.StatusOK, out)
}
