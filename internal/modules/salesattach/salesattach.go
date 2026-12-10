// Package salesattach keeps files (photos, PDFs) with a sales document: a signed delivery challan, the customer's purchase
// order, a photo of the goods. Files are stored in Postgres, capped at 8 MB each, and only the document's own organisation
// can read them (row-level security plus an explicit document-ownership check).
package salesattach

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"rechvix/internal/platform/audit"
	"rechvix/internal/platform/database"
	httpx "rechvix/internal/platform/http"
	"rechvix/internal/platform/permissions"
)

const maxBytes = 8 * 1024 * 1024

// maxPerDocument stops a runaway client filling the database through one invoice.
const maxPerDocument = 20

var (
	ErrInvalid  = errors.New("salesattach: invalid attachment")
	ErrNotFound = errors.New("salesattach: not found")
)

var allowedTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true, "application/pdf": true}

// Attachment is the listing shape; the bytes are only returned by Get.
type Attachment struct {
	ID            uuid.UUID `json:"id"`
	DocumentID    uuid.UUID `json:"sales_document_id"`
	Filename      string    `json:"filename"`
	ContentType   string    `json:"content_type"`
	FileSizeBytes int64     `json:"file_size_bytes"`
	CreatedAt     time.Time `json:"created_at"`
}

type File struct {
	Attachment
	Data []byte `json:"-"`
}

type Service struct {
	pool        *database.Pool
	permissions *permissions.Checker
	audit       audit.Recorder
	now         func() time.Time
}

func NewService(pool *database.Pool, p *permissions.Checker, a audit.Recorder) *Service {
	return &Service{pool: pool, permissions: p, audit: a, now: time.Now}
}

// safeName keeps only the last path element and drops control characters, so a name can't carry a path or header tricks.
func safeName(n string) string {
	n = strings.ReplaceAll(n, "\\", "/")
	if i := strings.LastIndex(n, "/"); i >= 0 {
		n = n[i+1:]
	}
	n = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 || r == '"' {
			return -1
		}
		return r
	}, n)
	n = strings.TrimSpace(n)
	if len(n) > 200 {
		n = n[:200]
	}
	return n
}

// documentExists confirms the document belongs to the caller's organisation (RLS already filters; this turns "not yours" into a clean not-found).
func (s *Service) documentExists(ctx context.Context, orgID, docID uuid.UUID) error {
	var one int
	err := s.pool.Q(ctx).QueryRow(ctx, `SELECT 1 FROM sales_documents WHERE id = $1 AND organisation_id = $2`, docID, orgID).Scan(&one)
	if err != nil {
		return ErrNotFound
	}
	return nil
}

func (s *Service) Upload(ctx context.Context, p permissions.Principal, docID uuid.UUID, filename, contentType string, data []byte) (*Attachment, error) {
	if err := s.permissions.HasAny(ctx, p, "sales.create"); err != nil {
		return nil, err
	}
	filename = safeName(filename)
	switch {
	case filename == "":
		return nil, fmt.Errorf("%w: a file name is required", ErrInvalid)
	case len(data) == 0:
		return nil, fmt.Errorf("%w: the file is empty", ErrInvalid)
	case len(data) > maxBytes:
		return nil, fmt.Errorf("%w: the file is too large, use one under 8 MB", ErrInvalid)
	case !allowedTypes[contentType]:
		return nil, fmt.Errorf("%w: the file must be a PNG, JPEG, WEBP or PDF", ErrInvalid)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	a := &Attachment{ID: id, DocumentID: docID, Filename: filename, ContentType: contentType, FileSizeBytes: int64(len(data)), CreatedAt: s.now()}
	err = s.pool.RunScoped(ctx, p.OrganisationID, func(ctx context.Context) error {
		if err := s.documentExists(ctx, p.OrganisationID, docID); err != nil {
			return err
		}
		var n int
		if err := s.pool.Q(ctx).QueryRow(ctx, `SELECT count(*) FROM sales_document_attachments WHERE sales_document_id = $1`, docID).Scan(&n); err != nil {
			return err
		}
		if n >= maxPerDocument {
			return fmt.Errorf("%w: a document can hold at most %d files", ErrInvalid, maxPerDocument)
		}
		if _, err := s.pool.Q(ctx).Exec(ctx, `
			INSERT INTO sales_document_attachments(id, organisation_id, sales_document_id, filename, content_type, file_data, file_size_bytes, created_by, created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, p.OrganisationID, docID, filename, contentType, data, len(data), p.UserID, a.CreatedAt); err != nil {
			return err
		}
		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: p.OrganisationID, ActorUserID: &p.UserID, ActorType: audit.ActorUser,
			Action: "sales_attachment.uploaded", EntityType: "sales_document_attachment", EntityID: &id,
			AfterState: map[string]any{"sales_document_id": docID, "filename": filename, "size_bytes": len(data)}, At: a.CreatedAt,
		})
	})
	if err != nil {
		return nil, err
	}
	return a, nil
}

func (s *Service) List(ctx context.Context, p permissions.Principal, docID uuid.UUID) ([]Attachment, error) {
	if err := s.permissions.HasAny(ctx, p, "sales.view"); err != nil {
		return nil, err
	}
	out := []Attachment{}
	err := s.pool.RunScoped(ctx, p.OrganisationID, func(ctx context.Context) error {
		if err := s.documentExists(ctx, p.OrganisationID, docID); err != nil {
			return err
		}
		rows, err := s.pool.Q(ctx).Query(ctx, `
			SELECT id, sales_document_id, filename, content_type, file_size_bytes, created_at
			FROM sales_document_attachments WHERE sales_document_id = $1 AND organisation_id = $2 ORDER BY created_at`, docID, p.OrganisationID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var a Attachment
			if err := rows.Scan(&a.ID, &a.DocumentID, &a.Filename, &a.ContentType, &a.FileSizeBytes, &a.CreatedAt); err != nil {
				return err
			}
			out = append(out, a)
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) Get(ctx context.Context, p permissions.Principal, id uuid.UUID) (*File, error) {
	if err := s.permissions.HasAny(ctx, p, "sales.view"); err != nil {
		return nil, err
	}
	var f File
	err := s.pool.RunScoped(ctx, p.OrganisationID, func(ctx context.Context) error {
		err := s.pool.Q(ctx).QueryRow(ctx, `
			SELECT id, sales_document_id, filename, content_type, file_size_bytes, created_at, file_data
			FROM sales_document_attachments WHERE id = $1 AND organisation_id = $2`, id, p.OrganisationID).
			Scan(&f.ID, &f.DocumentID, &f.Filename, &f.ContentType, &f.FileSizeBytes, &f.CreatedAt, &f.Data)
		if err != nil {
			return ErrNotFound
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &f, nil
}

func (s *Service) Delete(ctx context.Context, p permissions.Principal, id uuid.UUID) error {
	if err := s.permissions.HasAny(ctx, p, "sales.create"); err != nil {
		return err
	}
	return s.pool.RunScoped(ctx, p.OrganisationID, func(ctx context.Context) error {
		tag, err := s.pool.Q(ctx).Exec(ctx, `DELETE FROM sales_document_attachments WHERE id = $1 AND organisation_id = $2`, id, p.OrganisationID)
		if err != nil {
			return err
		}
		if tag == 0 {
			return ErrNotFound
		}
		now := s.now()
		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: p.OrganisationID, ActorUserID: &p.UserID, ActorType: audit.ActorUser,
			Action: "sales_attachment.deleted", EntityType: "sales_document_attachment", EntityID: &id, At: now,
		})
	})
}

// Handlers exposes the endpoints under /sales.
type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

func (h *Handlers) Mount(r chi.Router) {
	r.Post("/sales/documents/{id}/attachments", h.upload)
	r.Get("/sales/documents/{id}/attachments", h.list)
	r.Get("/sales/attachments/{id}", h.download)
	r.Delete("/sales/attachments/{id}", h.delete)
}

func writeErr(w http.ResponseWriter, r *http.Request, err error) {
	var forbidden *permissions.ErrForbidden
	switch {
	case errors.As(err, &forbidden):
		httpx.WriteError(w, r, httpx.NewForbidden("FORBIDDEN", "You do not have permission to perform this action."))
	case errors.Is(err, ErrNotFound):
		httpx.WriteError(w, r, &httpx.AppError{Status: http.StatusNotFound, Code: "NOT_FOUND", Message: "Not found."})
	case errors.Is(err, ErrInvalid):
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ATTACHMENT", strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": ")))
	default:
		httpx.WriteError(w, r, err)
	}
}

func idParam(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return uuid.Nil, false
	}
	return id, true
}

type uploadRequest struct {
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	DataBase64  string `json:"data_base64"`
}

func (h *Handlers) upload(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}
	// 8 MB of file is about 10.8 MB of base64; refuse anything much bigger before decoding it.
	r.Body = http.MaxBytesReader(w, r.Body, 12*1024*1024)
	var req uploadRequest
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_BODY", "Request body is malformed or too large."))
		return
	}
	data, err := base64.StdEncoding.DecodeString(req.DataBase64)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_DATA", "data_base64 must be valid base64."))
		return
	}
	p, _ := httpx.PrincipalFromContext(r.Context())
	a, err := h.svc.Upload(r.Context(), p, id, req.Filename, req.ContentType, data)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, a)
}

func (h *Handlers) list(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}
	p, _ := httpx.PrincipalFromContext(r.Context())
	list, err := h.svc.List(r.Context(), p, id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"attachments": list})
}

func (h *Handlers) download(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}
	p, _ := httpx.PrincipalFromContext(r.Context())
	f, err := h.svc.Get(r.Context(), p, id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	w.Header().Set("Content-Type", f.ContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename=%q", f.Filename))
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = w.Write(f.Data)
}

func (h *Handlers) delete(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}
	p, _ := httpx.PrincipalFromContext(r.Context())
	if err := h.svc.Delete(r.Context(), p, id); err != nil {
		writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
