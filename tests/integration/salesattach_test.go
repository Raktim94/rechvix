//go:build integration

package integration

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	"rechvix/internal/modules/salesattach"
	"rechvix/internal/platform/audit"
	"rechvix/internal/platform/permissions"
)

func TestSalesAttach_UploadListDownloadDeleteAndTenantIsolation(t *testing.T) {
	ctx := context.Background()
	salesSvc, _, accountingSvc, _ := newTestAccountingServices(t)
	fx := setupAccountingFixture(t, ctx, accountingSvc)
	doc := finalizeSimpleTaxInvoice(t, ctx, salesSvc, fx, "1", "100")
	svc := salesattach.NewService(sharedPool, permissions.NewChecker(permissions.NewPGStore(sharedPool), sharedPool), audit.NewPGRecorder(sharedPool))

	png := append([]byte{0x89, 'P', 'N', 'G'}, bytes.Repeat([]byte{1}, 100)...)
	a, err := svc.Upload(ctx, fx.Principal, doc.ID, `C:\fakepath\..\challan "1".png`, "image/png", png)
	if err != nil {
		t.Fatal(err)
	}
	if strings.ContainsAny(a.Filename, `\/"`) {
		t.Fatalf("file name kept path or quote characters: %q", a.Filename)
	}
	list, err := svc.List(ctx, fx.Principal, doc.ID)
	if err != nil || len(list) != 1 || list[0].ID != a.ID {
		t.Fatalf("list: %v %+v", err, list)
	}
	f, err := svc.Get(ctx, fx.Principal, a.ID)
	if err != nil || !bytes.Equal(f.Data, png) || f.ContentType != "image/png" {
		t.Fatalf("download did not return the same bytes: %v", err)
	}

	// Refused: wrong type, empty, too big.
	if _, err := svc.Upload(ctx, fx.Principal, doc.ID, "x.exe", "application/x-msdownload", png); !errors.Is(err, salesattach.ErrInvalid) {
		t.Fatalf("a program file must be refused, got %v", err)
	}
	if _, err := svc.Upload(ctx, fx.Principal, doc.ID, "e.png", "image/png", nil); !errors.Is(err, salesattach.ErrInvalid) {
		t.Fatalf("an empty file must be refused, got %v", err)
	}
	if _, err := svc.Upload(ctx, fx.Principal, doc.ID, "big.pdf", "application/pdf", make([]byte, 8*1024*1024+1)); !errors.Is(err, salesattach.ErrInvalid) {
		t.Fatalf("a file over 8 MB must be refused, got %v", err)
	}

	// Another organisation can neither see, read nor delete it, nor attach to this document.
	other := setupAccountingFixture(t, ctx, accountingSvc)
	if _, err := svc.List(ctx, other.Principal, doc.ID); !errors.Is(err, salesattach.ErrNotFound) {
		t.Fatalf("another tenant listing this document's files: %v", err)
	}
	if _, err := svc.Get(ctx, other.Principal, a.ID); !errors.Is(err, salesattach.ErrNotFound) {
		t.Fatalf("another tenant reading the file: %v", err)
	}
	if err := svc.Delete(ctx, other.Principal, a.ID); !errors.Is(err, salesattach.ErrNotFound) {
		t.Fatalf("another tenant deleting the file: %v", err)
	}
	if _, err := svc.Upload(ctx, other.Principal, doc.ID, "a.png", "image/png", png); !errors.Is(err, salesattach.ErrNotFound) {
		t.Fatalf("another tenant attaching to this document: %v", err)
	}
	if _, err := svc.List(ctx, fx.Principal, uuid.New()); !errors.Is(err, salesattach.ErrNotFound) {
		t.Fatalf("unknown document: %v", err)
	}

	if err := svc.Delete(ctx, fx.Principal, a.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := svc.List(ctx, fx.Principal, doc.ID); len(list) != 0 {
		t.Fatalf("file still listed after delete: %+v", list)
	}
}
