// Package app is the sales module's application/use-case layer. Mirrors
// internal/modules/purchases/app's shape. FinalizeDocument is where a
// document's tax snapshot (via taxation.Service.CalculateAndSnapshotTx)
// and stock effect (via inventory.RecordMovementForOtherModule) actually
// post — both inside this module's own RunScoped transaction, so the
// document's finalized state, its tax numbers, and its stock movement
// commit or roll back together (docs/architecture.md §2, brief §32).
package app

import (
	"context"
	"fmt"
	contactsdomain "rechvix/internal/modules/contacts/domain"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"

	accountingapp "rechvix/internal/modules/accounting/app"
	accountingdomain "rechvix/internal/modules/accounting/domain"
	catalogueapp "rechvix/internal/modules/catalogue/app"
	contactsapp "rechvix/internal/modules/contacts/app"
	esignapp "rechvix/internal/modules/esign"
	inventoryapp "rechvix/internal/modules/inventory/app"
	inventorydomain "rechvix/internal/modules/inventory/domain"
	orgapp "rechvix/internal/modules/organisation/app"
	orgdomain "rechvix/internal/modules/organisation/domain"
	pricingapp "rechvix/internal/modules/pricing/app"
	"rechvix/internal/modules/sales/domain"
	taxationapp "rechvix/internal/modules/taxation/app"
	taxdomain "rechvix/internal/modules/taxation/domain"
	verifactuapp "rechvix/internal/modules/verifactu/app"
	verifactudomain "rechvix/internal/modules/verifactu/domain"
	"rechvix/internal/platform/audit"
	"rechvix/internal/platform/database"
	"rechvix/internal/platform/money"
	"rechvix/internal/platform/numbering"
	"rechvix/internal/platform/outbox"
	"rechvix/internal/platform/permissions"
)

type Service struct {
	pool         database.Runner
	documents    domain.DocumentRepository
	lines        domain.DocumentLineRepository
	inventory    *inventoryapp.Service
	taxation     *taxationapp.Service
	catalogue    *catalogueapp.Service
	contacts     *contactsapp.Service
	organisation *orgapp.Service
	// pricing is optional (BillingLookup's price-resolution enrichment is
	// best-effort — a nil pricing service just means BillingLookup never
	// populates UnitPrice, everything else still works).
	pricing   *pricingapp.Service
	numbering *numbering.Service
	// accounting is optional (nil in Stage 5a/5b-era callers or tests that
	// don't need accounting posting) — a nil accounting means
	// FinalizeDocument skips the journal-posting step entirely rather than
	// panicking, so existing sales tests that predate Stage 6 keep working
	// unchanged. Any caller that wants Scenario E's ledger behavior must
	// pass a real *accountingapp.Service.
	accounting *accountingapp.Service
	// outbox is optional (nil in pre-Stage-8 callers/tests) — same
	// nil-checked pattern as accounting. A nil outbox means
	// FinalizeDocument simply doesn't queue an e-Invoice generation
	// request; everything else about finalize is unaffected (Stage 8's
	// government-integration is additive, not a hard dependency of
	// finalizing a sale).
	outbox outbox.Writer
	// verifactu is optional: when set, finalizing or cancelling an invoice for a Spanish company with VERI*FACTU
	// enabled appends its record to the tamper-evident chain inside the same transaction.
	verifactu *verifactuapp.Service
	// esign is optional: when set, a document the customer signed electronically carries a note saying so when printed.
	esign       *esignapp.Service
	permissions *permissions.Checker
	audit       audit.Recorder
	now         func() time.Time
}

func NewService(
	pool database.Runner,
	documents domain.DocumentRepository,
	lines domain.DocumentLineRepository,
	inventorySvc *inventoryapp.Service,
	taxationSvc *taxationapp.Service,
	catalogueSvc *catalogueapp.Service,
	contactsSvc *contactsapp.Service,
	organisationSvc *orgapp.Service,
	pricingSvc *pricingapp.Service,
	numberingSvc *numbering.Service,
	accountingSvc *accountingapp.Service,
	outboxWriter outbox.Writer,
	checker *permissions.Checker,
	recorder audit.Recorder,
) *Service {
	return &Service{pool: pool, documents: documents, lines: lines, inventory: inventorySvc, taxation: taxationSvc,
		catalogue: catalogueSvc, contacts: contactsSvc, organisation: organisationSvc, pricing: pricingSvc, numbering: numberingSvc,
		accounting: accountingSvc, outbox: outboxWriter, permissions: checker, audit: recorder, now: time.Now}
}

// WithESign enables the signed-by note on printed documents.
func (s *Service) WithESign(e *esignapp.Service) *Service {
	s.esign = e
	return s
}

// WithVerifactu enables the Spanish VERI*FACTU record chain for invoices.
func (s *Service) WithVerifactu(v *verifactuapp.Service) *Service {
	s.verifactu = v
	return s
}

// Permission codes are the ones migrations/0002_rbac_catalog.up.sql
// already pre-seeded for this module's exact brief §26 example list —
// same reuse-don't-duplicate rationale as purchases (migrations/0014's
// header comment).
// view is a coarse "can this user see sales documents AT ALL" gate —
// Checker.HasAny, not Require, because a team member restricted to one
// company (identity.CreateTeamMemberParams.LegalEntityIDs) holds only
// company-scoped sales.view grants, none of them unrestricted, and
// Require(ctx, principal, code, Scope{}) would reject every one of them
// (see TestRequire_BranchScopedGrantDoesNotMatchUnscopedRequest — that's
// correct there, wrong here). The ACTUAL per-company restriction is
// enforced separately: ListDocuments filters by
// AllowedLegalEntities("sales.view"), and GetDocument's row is already
// scoped to the caller's organisation by RLS + document ownership (a
// restricted caller can only ever reach a document ID belonging to
// their own or another company they hold sales.view for via
// ListDocuments in the first place).
func (s *Service) view(ctx context.Context, principal permissions.Principal) error {
	return s.permissions.HasAny(ctx, principal, "sales.view")
}

// create/editDraft/finalizePerm/discountPerm all check their permission
// scoped to the SPECIFIC company the target document belongs to (create:
// the new document's; the other three: an existing document's, resolved
// via documentLegalEntity by the caller before checking) — every one of
// these is exactly the same class of highest-risk gap: a company-
// restricted user acting on a document under a company they don't hold
// this permission for.
func (s *Service) create(ctx context.Context, principal permissions.Principal, legalEntityID uuid.UUID) error {
	return s.permissions.Require(ctx, principal, "sales.create", permissions.Scope{LegalEntityID: &legalEntityID})
}
func (s *Service) editDraft(ctx context.Context, principal permissions.Principal, legalEntityID uuid.UUID) error {
	return s.permissions.Require(ctx, principal, "sales.edit_draft", permissions.Scope{LegalEntityID: &legalEntityID})
}
func (s *Service) finalizePerm(ctx context.Context, principal permissions.Principal, legalEntityID uuid.UUID) error {
	return s.permissions.Require(ctx, principal, "sales.finalize", permissions.Scope{LegalEntityID: &legalEntityID})
}
func (s *Service) discountPerm(ctx context.Context, principal permissions.Principal, legalEntityID uuid.UUID) error {
	return s.permissions.Require(ctx, principal, "sales.discount", permissions.Scope{LegalEntityID: &legalEntityID})
}

// documentLegalEntity fetches just a sales document's LegalEntityID, in
// its own RunScoped — used to build a company-scoped Scope before the
// caller's own RunScoped opens (never nested — see
// purchases/app.Service.manageForBranch's identical note for the
// hazard this avoids).
func (s *Service) documentLegalEntity(ctx context.Context, orgID, documentID uuid.UUID) (uuid.UUID, error) {
	var legalEntityID uuid.UUID
	err := s.pool.RunScoped(ctx, orgID, func(ctx context.Context) error {
		doc, err := s.documents.GetByID(ctx, orgID, documentID)
		if err != nil {
			return err
		}
		legalEntityID = doc.LegalEntityID
		return nil
	})
	return legalEntityID, err
}

func documentPrefix(t domain.DocumentType) string {
	switch t {
	case domain.DocQuotation:
		return "QTN"
	case domain.DocProformaInvoice:
		return "PI"
	case domain.DocSalesOrder:
		return "SO"
	case domain.DocDeliveryChallan:
		return "DC"
	case domain.DocTaxInvoice:
		return "INV"
	case domain.DocPOSInvoice:
		return "POS"
	case domain.DocCreditNote:
		return "CN"
	case domain.DocDebitNote:
		return "DN"
	case domain.DocSalesReturn:
		return "SR"
	case domain.DocRecurringInvoice:
		return "RINV"
	default:
		return "SDOC"
	}
}

type CreateDocumentParams struct {
	LegalEntityID             uuid.UUID
	BranchID                  uuid.UUID
	WarehouseID               uuid.UUID
	CustomerPartyID           uuid.UUID
	DocumentType              domain.DocumentType
	ReferenceDocumentID       *uuid.UUID
	IssueDate                 time.Time
	DueDate                   *time.Time
	SupplyDate                *time.Time
	BillingAddressID          *uuid.UUID
	ShippingAddressID         *uuid.UUID
	CustomerTaxRegistrationID *uuid.UUID
	// PlaceOfSupplyStateCode is taken as a direct input rather than
	// re-derived from the customer's address at finalize time — where a
	// supply is "deemed to occur" for GST purposes has real legal nuance
	// (bill-to vs. ship-to, specific-goods exceptions) this project isn't
	// going to silently guess (brief Rule 2: never invent a government
	// rule); the caller (eventually a UI defaulting it from the shipping
	// address, still overridable) supplies it explicitly, and it is then
	// immutable once set on the document (brief §55).
	PlaceOfSupplyStateCode string
	CustomerCountry        string
	SupplyRegion           string
	CustomerTaxExempt      bool
	EquivalenceSurcharge   bool
	InvoiceLanguage        string
	SalespersonUserID      *uuid.UUID
	PriceListID            *uuid.UUID
	CurrencyCode           string
	BaseCurrencyCode       string
	ExchangeRate           decimal.Decimal
	PricingMode            taxdomain.PricingMode
	CustomerReference      string
	Transporter            string
	VehicleNumber          string
	ShippingTerms          string
	Notes                  string
	TermsAndConditions     string
	PaymentTermsDays       int
}

func (s *Service) CreateDocument(ctx context.Context, principal permissions.Principal, p CreateDocumentParams) (*domain.Document, error) {
	if err := s.create(ctx, principal, p.LegalEntityID); err != nil {
		return nil, err
	}
	if !domain.ValidDocumentType(p.DocumentType) {
		return nil, domain.ErrInvalidDocumentType
	}
	if !orgapp.ValidInvoiceLanguage(strings.ToLower(strings.TrimSpace(p.InvoiceLanguage))) {
		return nil, domain.ErrInvalidInvoiceLanguage
	}
	id, err := uuid.NewV7()
	if err != nil {
		return nil, fmt.Errorf("sales: generating sales_document id: %w", err)
	}
	now := s.now()
	issueDate := p.IssueDate
	if issueDate.IsZero() {
		issueDate = now
	}
	pricingMode := p.PricingMode
	if pricingMode == "" {
		pricingMode = taxdomain.PricingExclusive
	}
	exchangeRate := p.ExchangeRate // validated against the company currency inside the transaction below
	d := &domain.Document{
		ID: id, OrganisationID: principal.OrganisationID, LegalEntityID: p.LegalEntityID, BranchID: p.BranchID,
		WarehouseID: p.WarehouseID, CustomerPartyID: p.CustomerPartyID, DocumentType: p.DocumentType,
		ReferenceDocumentID: p.ReferenceDocumentID, Status: domain.StatusDraft, IssueDate: issueDate,
		DueDate: p.DueDate, SupplyDate: p.SupplyDate, BillingAddressID: s.billingAddressFor(ctx, principal, p.CustomerPartyID, p.BillingAddressID), ShippingAddressID: p.ShippingAddressID,
		CustomerTaxRegistrationID: p.CustomerTaxRegistrationID, PlaceOfSupplyStateCode: p.PlaceOfSupplyStateCode,
		CustomerCountry: strings.ToUpper(strings.TrimSpace(p.CustomerCountry)), SupplyRegion: strings.ToUpper(strings.TrimSpace(p.SupplyRegion)),
		CustomerTaxExempt: p.CustomerTaxExempt, EquivalenceSurcharge: p.EquivalenceSurcharge,
		InvoiceLanguage:   strings.ToLower(strings.TrimSpace(p.InvoiceLanguage)),
		SalespersonUserID: p.SalespersonUserID, PriceListID: p.PriceListID, CurrencyCode: p.CurrencyCode,
		BaseCurrencyCode: p.BaseCurrencyCode, ExchangeRate: exchangeRate, PricingMode: pricingMode,
		CustomerReference: p.CustomerReference, Transporter: p.Transporter, VehicleNumber: p.VehicleNumber,
		ShippingTerms: p.ShippingTerms, Notes: p.Notes, TermsAndConditions: p.TermsAndConditions,
		PaymentTermsDays: p.PaymentTermsDays, CreatedBy: principal.UserID, CreatedAt: now, UpdatedAt: now,
	}
	err = s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		// Currency rules. The books are kept in the company's currency (carried by ctx);
		// a document may be issued in another currency only with an explicit exchange rate,
		// so foreign money is never booked as if it were company currency.
		base := money.LedgerCurrency(ctx)
		if d.BaseCurrencyCode == "" {
			d.BaseCurrencyCode = base
		} else if d.BaseCurrencyCode != base {
			return domain.ErrBaseCurrencyMismatch
		}
		if _, ok := money.MinorDigits(d.CurrencyCode); !ok {
			return domain.ErrUnknownCurrency
		}
		switch {
		case d.CurrencyCode == base:
			d.ExchangeRate = decimal.NewFromInt(1)
		case !d.ExchangeRate.IsPositive():
			return domain.ErrExchangeRateRequired
		}
		// The numbering period follows the issuing legal entity's country (India:
		// April-March; elsewhere the calendar year).
		legalEntity, err := s.organisation.GetLegalEntityForOtherModule(ctx, principal.OrganisationID, p.LegalEntityID)
		if err != nil {
			return fmt.Errorf("sales: resolving legal entity for numbering: %w", err)
		}
		number, err := s.numbering.NextDocumentNumberFor(ctx, principal.OrganisationID, p.BranchID, string(p.DocumentType), documentPrefix(p.DocumentType), issueDate, legalEntity.CountryCode)
		if err != nil {
			return err
		}
		d.DocumentNumber = number
		if err := s.documents.Create(ctx, d); err != nil {
			return err
		}
		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: principal.OrganisationID, ActorUserID: &principal.UserID, ActorType: audit.ActorUser,
			Action: "sales_document.created", EntityType: "sales_document", EntityID: &id,
			AfterState: map[string]any{"document_type": string(p.DocumentType), "document_number": d.DocumentNumber}, At: now,
		})
	})
	if err != nil {
		return nil, err
	}
	return d, nil
}

// GetDocument's check is two-tier: view (HasAny — cheap, fails closed
// before touching the database for a caller who holds sales.view
// nowhere at all), THEN — once the document's own company is known — a
// properly Scope{LegalEntityID}'d Require, so a caller restricted to
// company A can't read a company B document's full detail by ID even
// though the coarse view gate alone would have let them.
func (s *Service) GetDocument(ctx context.Context, principal permissions.Principal, id uuid.UUID) (*domain.Document, []*domain.DocumentLine, error) {
	if err := s.view(ctx, principal); err != nil {
		return nil, nil, err
	}
	var doc *domain.Document
	var lines []*domain.DocumentLine
	err := s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		var err error
		doc, err = s.documents.GetByID(ctx, principal.OrganisationID, id)
		if err != nil {
			return err
		}
		lines, err = s.lines.ListByDocument(ctx, id)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	if err := s.permissions.Require(ctx, principal, "sales.view", permissions.Scope{LegalEntityID: &doc.LegalEntityID}); err != nil {
		return nil, nil, err
	}
	return doc, lines, nil
}

// GetDocumentForOtherModule is a cross-module read (Stage 8) — same
// pattern and rationale as organisation.GetLegalEntityForOtherModule: no
// permission check (the caller's own already-checked path authorizes
// this), and does NOT open its own transaction — the only caller
// (einvoice.Service, invoked from apps/worker's outbox poller) is already
// inside a RunScoped(ctx, orgID, ...) block when it calls this.
func (s *Service) GetDocumentForOtherModule(ctx context.Context, orgID, id uuid.UUID) (*domain.Document, []*domain.DocumentLine, error) {
	doc, err := s.documents.GetByID(ctx, orgID, id)
	if err != nil {
		return nil, nil, err
	}
	lines, err := s.lines.ListByDocument(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	return doc, lines, nil
}

// legalEntityID, when set, restricts the list to that one company (the
// frontend's currently-selected one); nil asks for every company this
// principal can see. Either way the result is intersected with what
// AllowedLegalEntities reports for sales.view — a company-restricted
// caller can never see another company's documents by simply omitting
// the filter, and a caller asking for a company outside their grants
// gets an empty list, not an error (matches how a normal, unfiltered
// list request already silently reflects "whatever you're allowed to
// see" rather than 403ing).
func (s *Service) ListDocuments(ctx context.Context, principal permissions.Principal, documentType *domain.DocumentType, legalEntityID *uuid.UUID) ([]*domain.Document, error) {
	if err := s.view(ctx, principal); err != nil {
		return nil, err
	}
	unrestricted, allowed, err := s.permissions.AllowedLegalEntities(ctx, principal, "sales.view")
	if err != nil {
		return nil, err
	}
	filter := permissions.ResolveLegalEntityFilter(unrestricted, allowed, legalEntityID)
	if filter != nil && len(filter) == 0 {
		return nil, nil
	}
	var result []*domain.Document
	err = s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		var err error
		result, err = s.documents.ListByOrganisation(ctx, principal.OrganisationID, documentType, filter)
		return err
	})
	return result, err
}

type AddLineParams struct {
	DocumentID         uuid.UUID
	ProductVariantID   uuid.UUID
	UnitID             uuid.UUID
	Quantity           decimal.Decimal
	UnitPrice          decimal.Decimal
	LineDiscountAmount decimal.Decimal
	BatchCode          string
	SerialCode         string
}

// AddLine appends a line to a DRAFT document. Business-document
// immutability (brief §31): a FINALIZED or CANCELLED document rejects
// this with ErrDocumentNotDraft. The catalogue lookup (for the HSN/SAC
// snapshot) runs BEFORE this method opens its own transaction, not nested
// inside it — a deliberate choice, same reasoning taxation.Service's own
// doc comment gives for CalculateAndSnapshot: a plain read doesn't need
// single-transaction atomicity with the write that follows, and this
// avoids a nested RunScoped call entirely rather than relying on it being
// merely harmless.
func (s *Service) AddLine(ctx context.Context, principal permissions.Principal, p AddLineParams) (*domain.DocumentLine, error) {
	legalEntityID, err := s.documentLegalEntity(ctx, principal.OrganisationID, p.DocumentID)
	if err != nil {
		return nil, err
	}
	if err := s.editDraft(ctx, principal, legalEntityID); err != nil {
		return nil, err
	}
	if p.LineDiscountAmount.IsPositive() {
		if err := s.discountPerm(ctx, principal, legalEntityID); err != nil {
			return nil, err
		}
	}
	_, product, err := s.catalogue.GetVariantWithProduct(ctx, principal, p.ProductVariantID)
	if err != nil {
		return nil, fmt.Errorf("sales: resolving product for line: %w", err)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return nil, fmt.Errorf("sales: generating sales_document_line id: %w", err)
	}
	now := s.now()
	var line *domain.DocumentLine
	err = s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		doc, err := s.documents.GetByID(ctx, principal.OrganisationID, p.DocumentID)
		if err != nil {
			return err
		}
		if doc.Status != domain.StatusDraft {
			return domain.ErrDocumentNotDraft
		}
		existing, err := s.lines.ListByDocument(ctx, p.DocumentID)
		if err != nil {
			return err
		}
		unitPrice, err := money.New(p.UnitPrice, doc.CurrencyCode)
		if err != nil {
			return fmt.Errorf("sales: %w", err)
		}
		discount, err := money.New(p.LineDiscountAmount, doc.CurrencyCode)
		if err != nil {
			return fmt.Errorf("sales: %w", err)
		}
		lineTotalDecimal := p.Quantity.Mul(p.UnitPrice).Sub(p.LineDiscountAmount)
		lineTotal, err := money.New(lineTotalDecimal, doc.CurrencyCode)
		if err != nil {
			return fmt.Errorf("sales: %w", err)
		}
		line = &domain.DocumentLine{
			ID: id, OrganisationID: principal.OrganisationID, SalesDocumentID: p.DocumentID,
			LineNumber: len(existing) + 1, ProductVariantID: p.ProductVariantID, UnitID: p.UnitID,
			Quantity: p.Quantity, UnitPrice: unitPrice, LineDiscountAmount: discount,
			HSNSACCode: product.HSNSACCode, LineTotal: lineTotal,
			BatchCode: p.BatchCode, SerialCode: p.SerialCode, CreatedAt: now,
		}
		if err := s.lines.Create(ctx, line); err != nil {
			return err
		}
		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: principal.OrganisationID, ActorUserID: &principal.UserID, ActorType: audit.ActorUser,
			Action: "sales_document_line.added", EntityType: "sales_document_line", EntityID: &id,
			AfterState: map[string]any{"document_id": p.DocumentID, "quantity": p.Quantity.String(), "unit_price": p.UnitPrice.String()}, At: now,
		})
	})
	if err != nil {
		return nil, err
	}
	return line, nil
}

type UpdateLineParams struct {
	DocumentID         uuid.UUID
	LineID             uuid.UUID
	Quantity           decimal.Decimal
	UnitPrice          decimal.Decimal
	LineDiscountAmount decimal.Decimal
}

// UpdateLine changes an existing line's quantity/price/discount on a
// DRAFT document — the billing counter's "fix a quantity" action, which
// had no path at all before this (see DocumentLineRepository's own doc
// comment). Recomputes LineTotal itself rather than trusting a
// caller-supplied total, same "server recalculates, never trusts a
// client-sent total" rule AddLine already follows.
func (s *Service) UpdateLine(ctx context.Context, principal permissions.Principal, p UpdateLineParams) (*domain.DocumentLine, error) {
	legalEntityID, err := s.documentLegalEntity(ctx, principal.OrganisationID, p.DocumentID)
	if err != nil {
		return nil, err
	}
	if err := s.editDraft(ctx, principal, legalEntityID); err != nil {
		return nil, err
	}
	if p.LineDiscountAmount.IsPositive() {
		if err := s.discountPerm(ctx, principal, legalEntityID); err != nil {
			return nil, err
		}
	}
	if !p.Quantity.IsPositive() {
		return nil, fmt.Errorf("sales: quantity must be positive")
	}
	var line *domain.DocumentLine
	err = s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		doc, err := s.documents.GetByID(ctx, principal.OrganisationID, p.DocumentID)
		if err != nil {
			return err
		}
		if doc.Status != domain.StatusDraft {
			return domain.ErrDocumentNotDraft
		}
		existing, err := s.lines.GetByID(ctx, principal.OrganisationID, p.LineID)
		if err != nil {
			return err
		}
		if existing.SalesDocumentID != p.DocumentID {
			return domain.ErrNotFound
		}
		unitPrice, err := money.New(p.UnitPrice, doc.CurrencyCode)
		if err != nil {
			return fmt.Errorf("sales: %w", err)
		}
		discount, err := money.New(p.LineDiscountAmount, doc.CurrencyCode)
		if err != nil {
			return fmt.Errorf("sales: %w", err)
		}
		lineTotalDecimal := p.Quantity.Mul(p.UnitPrice).Sub(p.LineDiscountAmount)
		lineTotal, err := money.New(lineTotalDecimal, doc.CurrencyCode)
		if err != nil {
			return fmt.Errorf("sales: %w", err)
		}
		existing.Quantity = p.Quantity
		existing.UnitPrice = unitPrice
		existing.LineDiscountAmount = discount
		existing.LineTotal = lineTotal
		if err := s.lines.Update(ctx, existing); err != nil {
			return err
		}
		line = existing
		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: principal.OrganisationID, ActorUserID: &principal.UserID, ActorType: audit.ActorUser,
			Action: "sales_document_line.updated", EntityType: "sales_document_line", EntityID: &p.LineID,
			AfterState: map[string]any{"document_id": p.DocumentID, "quantity": p.Quantity.String(), "unit_price": p.UnitPrice.String()}, At: s.now(),
		})
	})
	if err != nil {
		return nil, err
	}
	return line, nil
}

// DeleteLine removes a line from a DRAFT document — the billing
// counter's "remove an item scanned by mistake" action. Line numbers
// are not renumbered after a delete (a DRAFT-only, display-order
// concern, not worth the extra writes).
func (s *Service) DeleteLine(ctx context.Context, principal permissions.Principal, documentID, lineID uuid.UUID) error {
	legalEntityID, err := s.documentLegalEntity(ctx, principal.OrganisationID, documentID)
	if err != nil {
		return err
	}
	if err := s.editDraft(ctx, principal, legalEntityID); err != nil {
		return err
	}
	now := s.now()
	return s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		doc, err := s.documents.GetByID(ctx, principal.OrganisationID, documentID)
		if err != nil {
			return err
		}
		if doc.Status != domain.StatusDraft {
			return domain.ErrDocumentNotDraft
		}
		existing, err := s.lines.GetByID(ctx, principal.OrganisationID, lineID)
		if err != nil {
			return err
		}
		if existing.SalesDocumentID != documentID {
			return domain.ErrNotFound
		}
		if err := s.lines.Delete(ctx, principal.OrganisationID, lineID); err != nil {
			return err
		}
		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: principal.OrganisationID, ActorUserID: &principal.UserID, ActorType: audit.ActorUser,
			Action: "sales_document_line.deleted", EntityType: "sales_document_line", EntityID: &lineID,
			AfterState: map[string]any{"document_id": documentID}, At: now,
		})
	})
}

// FinalizeDocument transitions a DRAFT document to FINALIZED. In one
// transaction: calculates and snapshots tax (taxation.Service via
// gstindia), posts stock movements for StockAffecting document types
// (inventory.RecordMovementForOtherModule — rejecting finalization if
// stock is insufficient and the warehouse policy disallows negative
// stock, same as purchases), and updates the document's status and
// totals. If any step fails, nothing partial is left FINALIZED (brief
// §32).
func (s *Service) FinalizeDocument(ctx context.Context, principal permissions.Principal, documentID uuid.UUID) (*domain.Document, error) {
	legalEntityID, err := s.documentLegalEntity(ctx, principal.OrganisationID, documentID)
	if err != nil {
		return nil, err
	}
	if err := s.finalizePerm(ctx, principal, legalEntityID); err != nil {
		return nil, err
	}
	now := s.now()
	var doc *domain.Document
	err = s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		var err error
		doc, err = s.documents.GetByID(ctx, principal.OrganisationID, documentID)
		if err != nil {
			return err
		}
		if doc.Status != domain.StatusDraft {
			return domain.ErrDocumentNotDraft
		}
		lines, err := s.lines.ListByDocument(ctx, documentID)
		if err != nil {
			return err
		}
		if len(lines) == 0 {
			return domain.ErrEmptyDocument
		}

		legalEntity, err := s.organisation.GetLegalEntityForOtherModule(ctx, principal.OrganisationID, doc.LegalEntityID)
		if err != nil {
			return fmt.Errorf("sales: resolving supplier legal entity: %w", err)
		}

		taxLines := make([]taxdomain.TaxableLine, 0, len(lines))
		for _, l := range lines {
			taxLines = append(taxLines, taxdomain.TaxableLine{
				LineRef:     fmt.Sprintf("%d", l.LineNumber),
				HSNSACCode:  l.HSNSACCode,
				Amount:      l.LineTotal,
				PricingMode: doc.PricingMode,
			})
		}
		taxDoc, taxLineRows, taxComponentRows, err := s.taxation.CalculateAndSnapshotTx(ctx, taxationapp.SnapshotRequest{
			ReferenceType: "sales_document",
			ReferenceID:   &doc.ID,
			Input: taxdomain.TaxCalculationInput{
				OrganisationID:    principal.OrganisationID,
				Lines:             taxLines,
				SupplierStateCode: legalEntity.GSTStateCode,
				SupplyPlace:       taxdomain.PlaceOfSupply{StateCode: doc.PlaceOfSupplyStateCode},
				DocumentDate:      doc.IssueDate,
				SupplyType:        taxdomain.SupplyB2C,
				CurrencyCode:      doc.CurrencyCode,
				// Non-India regimes (the dispatcher ignores these for India).
				ExchangeRate:          doc.ExchangeRate,
				SupplierCountry:       legalEntity.CountryCode,
				CustomerCountry:       doc.CustomerCountry,
				SupplyRegion:          doc.SupplyRegion,
				CustomerTaxRegistered: doc.CustomerTaxRegistrationID != nil,
				CustomerTaxExempt:     doc.CustomerTaxExempt,
				EquivalenceSurcharge:  doc.EquivalenceSurcharge,
				CollectionRegions:     legalEntity.USCollectionRegions,
			},
		})
		if err != nil {
			return fmt.Errorf("calculating tax: %w", err)
		}
		if domain.RevenueAffecting(doc.DocumentType) && !taxDoc.GrandTotal.Decimal().IsPositive() {
			return domain.ErrZeroValueDocument
		}

		// An invoice built from delivery challans must not take the goods out of stock a second time: each challan
		// already did when it was finalized.
		fromChallans, err := s.documents.HasSources(ctx, documentID)
		if err != nil {
			return err
		}
		if domain.StockAffecting(doc.DocumentType) && !fromChallans {
			movementType := inventorydomain.MovementSale
			if domain.MovementTypeFor(doc.DocumentType) == "SALE_RETURN" {
				movementType = inventorydomain.MovementSaleReturn
			}
			for _, line := range lines {
				params := inventoryapp.RecordMovementParams{
					WarehouseID: doc.WarehouseID, ProductVariantID: line.ProductVariantID, MovementType: movementType,
					UnitID: line.UnitID, Quantity: line.Quantity,
					ReferenceType: "sales_document", ReferenceID: &doc.ID,
					Notes: fmt.Sprintf("%s %s line %d", doc.DocumentType, doc.DocumentNumber, line.LineNumber),
				}
				if line.BatchCode != "" {
					batchCode := line.BatchCode
					params.BatchCode = &batchCode
				}
				if line.SerialCode != "" {
					serialCode := line.SerialCode
					params.SerialCode = &serialCode
				}
				if _, err := s.inventory.RecordMovementForOtherModule(ctx, principal.OrganisationID, principal.UserID, params); err != nil {
					return fmt.Errorf("posting stock movement for line %d: %w", line.LineNumber, err)
				}
			}
		}

		// The ledger is in the company's currency. For a foreign-currency document each part
		// (net, tax) is converted at the document's rate and rounded once, and the receivable is
		// their sum, so the journal always balances and no cent is invented.
		salesBase, err := toBase(taxDoc.TotalTaxableAmount, doc.ExchangeRate, doc.BaseCurrencyCode)
		if err != nil {
			return err
		}
		taxBase, err := toBase(taxDoc.TotalTaxAmount, doc.ExchangeRate, doc.BaseCurrencyCode)
		if err != nil {
			return err
		}
		grandBase := salesBase.Add(taxBase)

		if s.accounting != nil && domain.RevenueAffecting(doc.DocumentType) {
			customerID := doc.CustomerPartyID
			debitCode, creditSalesCode, creditTaxCode := accountingdomain.CodeAccountsReceivable, accountingdomain.CodeSales, accountingdomain.CodeGSTOutputTaxPayable
			lines := []accountingapp.JournalLineRequest{
				{AccountCode: debitCode, PartyID: &customerID, Debit: grandBase, Description: "Sale " + doc.DocumentNumber},
				{AccountCode: creditSalesCode, Credit: salesBase, Description: "Sale " + doc.DocumentNumber},
			}
			if taxBase.IsPositive() {
				lines = append(lines, accountingapp.JournalLineRequest{AccountCode: creditTaxCode, Credit: taxBase, Description: "Sale " + doc.DocumentNumber})
			}
			if domain.ReducesReceivable(doc.DocumentType) {
				// A credit note / sales return reduces what the customer
				// owes and reduces recognized revenue — post with reversed
				// polarity (Cr AR / Dr Sales + Dr Tax) instead of building
				// a second code path: swap each line's Debit/Credit.
				for i := range lines {
					lines[i].Debit, lines[i].Credit = lines[i].Credit, lines[i].Debit
				}
			}
			if _, err := s.accounting.PostTx(ctx, principal, accountingapp.JournalRequest{
				OrganisationID: principal.OrganisationID, SourceType: "sales_document", SourceID: &doc.ID,
				JournalDate: doc.IssueDate, Description: "Sale " + doc.DocumentNumber, CreatedBy: principal.UserID, Lines: lines,
			}); err != nil {
				return fmt.Errorf("posting sale journal: %w", err)
			}
		}

		if err := s.documents.UpdateFinalizedTotals(ctx, documentID, taxDoc.ID, taxDoc.GrandTotal.Decimal(), grandBase); err != nil {
			return err
		}
		if err := s.documents.UpdateStatus(ctx, documentID, domain.StatusFinalized, &now); err != nil {
			return err
		}
		doc.Status = domain.StatusFinalized
		doc.FinalizedAt = &now
		doc.TaxDocumentID = &taxDoc.ID
		grandTotal := taxDoc.GrandTotal
		doc.GrandTotalAmount = &grandTotal
		if baseTotal, err := money.New(grandBase, doc.BaseCurrencyCode); err == nil {
			doc.GrandTotalBaseAmount = &baseTotal
		}

		if s.verifactu != nil {
			if err := s.recordVerifactuIssued(ctx, principal, doc, legalEntity, taxDoc, taxLineRows, taxComponentRows); err != nil {
				return fmt.Errorf("recording the VERI*FACTU invoice record: %w", err)
			}
		}

		// Queue e-Invoice generation (Stage 8) atomically with
		// finalization itself — one more INSERT inside this same
		// transaction (docs/architecture.md §9/§34), never a second,
		// separate government-API call inline here. TAX_INVOICE only for
		// now (the document type e-invoicing actually applies to);
		// CREDIT_NOTE/DEBIT_NOTE e-invoicing is a real brief §9 scenario
		// but is left as a follow-up rather than guessed at under this
		// stage's time budget — see the Stage 8 report.
		if s.outbox != nil && doc.DocumentType == domain.DocTaxInvoice {
			if err := s.outbox.Enqueue(ctx, principal.OrganisationID, "einvoice.generate",
				"einvoice:generate:"+doc.ID.String(),
				map[string]any{"sales_document_id": doc.ID}); err != nil {
				return fmt.Errorf("queuing e-invoice generation: %w", err)
			}
		}

		// Webhook fan-out source event (Stage 9, docs/adr/0005). Sales has
		// no idea webhooks exists — this is a bare outbox enqueue using
		// brief §38's event catalog name; webhooks.Service registers its
		// own handler against "invoice.finalized" in apps/worker.
		if s.outbox != nil {
			if err := s.outbox.Enqueue(ctx, principal.OrganisationID, "invoice.finalized",
				"webhook-source:invoice.finalized:"+doc.ID.String(),
				map[string]any{"document_id": doc.ID, "document_number": doc.DocumentNumber,
					"document_type": string(doc.DocumentType)}); err != nil {
				return fmt.Errorf("queuing invoice.finalized webhook event: %w", err)
			}
		}

		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: principal.OrganisationID, ActorUserID: &principal.UserID, ActorType: audit.ActorUser,
			Action: "sales_document.finalized", EntityType: "sales_document", EntityID: &documentID,
			AfterState: map[string]any{"document_type": string(doc.DocumentType), "document_number": doc.DocumentNumber,
				"line_count": len(lines), "grand_total": taxDoc.GrandTotal.StringFixed(money.RoundHalfUp)}, At: now,
		})
	})
	if err != nil {
		return nil, err
	}
	return doc, nil
}

// ConvertDocument creates a new DRAFT document of targetType, copying the
// source document's header and lines (fresh line numbers, editable before
// the new document is itself finalized) — the estimate/quotation->invoice,
// sales-order->invoice, and delivery-challan->invoice conversion flows
// (brief §5) are all this one generic operation parameterized by
// targetType, not three separate code paths. The source must be
// FINALIZED (a DRAFT quotation isn't confirmed yet — converting an
// unconfirmed draft would be premature) — this is a judgment call, not a
// brief-mandated rule; a business that wants to convert from DRAFT can
// finalize the quotation first, which costs nothing since a quotation
// finalize doesn't affect stock.
// lineQuantities is an optional partial-quantity override, keyed by
// SOURCE line ID: nil or empty copies every line at its full original
// quantity (unchanged behavior — every existing caller of
// ConvertDocument gets exactly what it got before this parameter
// existed). Non-empty restricts the copy to only the line IDs present as
// keys, each at the given quantity — the SALES_RETURN/CREDIT_NOTE case,
// where a customer returning one defective item out of a five-line
// invoice must not silently also return the other four. There is no
// line-update/delete endpoint on ANY sales document (finalized or
// draft) to fix this up after the fact, so the override has to apply at
// copy time.
func (s *Service) ConvertDocument(ctx context.Context, principal permissions.Principal, sourceDocumentID uuid.UUID, targetType domain.DocumentType, lineQuantities map[uuid.UUID]decimal.Decimal) (*domain.Document, error) {
	// No standalone sales.create check here (unlike before this method
	// took a company-scoped Scope{LegalEntityID}) — the target document's
	// company is always the SOURCE document's (a conversion never moves
	// companies), which isn't known until GetDocument below resolves it,
	// and CreateDocument's own s.create call a few lines down already
	// checks it scoped to source.LegalEntityID.
	if !domain.ValidDocumentType(targetType) {
		return nil, domain.ErrInvalidDocumentType
	}
	source, sourceLines, err := s.GetDocument(ctx, principal, sourceDocumentID)
	if err != nil {
		return nil, err
	}
	if source.Status != domain.StatusFinalized {
		return nil, domain.ErrDocumentNotFinalized
	}
	if len(lineQuantities) > 0 {
		for _, sl := range sourceLines {
			qty, ok := lineQuantities[sl.ID]
			if !ok {
				continue
			}
			if qty.GreaterThan(sl.Quantity) {
				return nil, domain.ErrReturnQuantityExceedsSource
			}
		}
	}
	refID := source.ID
	target, err := s.CreateDocument(ctx, principal, CreateDocumentParams{
		LegalEntityID: source.LegalEntityID, BranchID: source.BranchID, WarehouseID: source.WarehouseID,
		CustomerPartyID: source.CustomerPartyID, DocumentType: targetType, ReferenceDocumentID: &refID,
		IssueDate: s.now(), BillingAddressID: source.BillingAddressID, ShippingAddressID: source.ShippingAddressID,
		CustomerTaxRegistrationID: source.CustomerTaxRegistrationID, PlaceOfSupplyStateCode: source.PlaceOfSupplyStateCode,
		CustomerCountry: source.CustomerCountry, SupplyRegion: source.SupplyRegion,
		CustomerTaxExempt: source.CustomerTaxExempt, EquivalenceSurcharge: source.EquivalenceSurcharge,
		InvoiceLanguage:   source.InvoiceLanguage,
		SalespersonUserID: source.SalespersonUserID, PriceListID: source.PriceListID, CurrencyCode: source.CurrencyCode,
		BaseCurrencyCode: source.BaseCurrencyCode, ExchangeRate: source.ExchangeRate, PricingMode: source.PricingMode,
		CustomerReference: source.CustomerReference, Transporter: source.Transporter, VehicleNumber: source.VehicleNumber,
		ShippingTerms: source.ShippingTerms, Notes: source.Notes, TermsAndConditions: source.TermsAndConditions,
		PaymentTermsDays: source.PaymentTermsDays,
	})
	if err != nil {
		return nil, err
	}
	for _, sl := range sourceLines {
		qty := sl.Quantity
		discount := sl.LineDiscountAmount.Decimal()
		if len(lineQuantities) > 0 {
			override, ok := lineQuantities[sl.ID]
			if !ok || !override.IsPositive() {
				continue
			}
			qty = override
			// A line's discount is an amount off the whole line, so a part-return credits only its share of it
			// (copying it whole would credit a 1-of-4 return with the discount of all four).
			if qty.LessThan(sl.Quantity) && discount.IsPositive() {
				discount = discount.Mul(qty).DivRound(sl.Quantity, 6)
			}
		}
		if _, err := s.AddLine(ctx, principal, AddLineParams{
			DocumentID: target.ID, ProductVariantID: sl.ProductVariantID, UnitID: sl.UnitID,
			Quantity: qty, UnitPrice: sl.UnitPrice.Decimal(), LineDiscountAmount: discount,
			BatchCode: sl.BatchCode, SerialCode: sl.SerialCode,
		}); err != nil {
			return nil, fmt.Errorf("sales: copying line %d during conversion: %w", sl.LineNumber, err)
		}
	}
	if source.DocumentType == domain.DocDeliveryChallan && (targetType == domain.DocTaxInvoice || targetType == domain.DocPOSInvoice) {
		if err := s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
			return s.documents.LinkSources(ctx, principal.OrganisationID, target.ID, []uuid.UUID{source.ID})
		}); err != nil {
			return nil, err
		}
	}
	return target, nil
}

// ConvertDeliveryNotes bills several finalized delivery notes in one draft invoice. All must be for the same customer,
// company and currency and not yet billed. The invoice records which notes it covers, so finalizing it does not take the
// goods out of stock again (each delivery note already did), and cancelling it releases the notes.
func (s *Service) ConvertDeliveryNotes(ctx context.Context, principal permissions.Principal, sourceIDs []uuid.UUID) (*domain.Document, error) {
	if len(sourceIDs) == 0 {
		return nil, fmt.Errorf("%w: choose at least one delivery note", domain.ErrMixedDeliveryNotes)
	}
	seen := map[uuid.UUID]bool{}
	var sources []*domain.Document
	var linesBySource [][]*domain.DocumentLine
	for _, id := range sourceIDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		doc, lines, err := s.GetDocument(ctx, principal, id)
		if err != nil {
			return nil, err
		}
		if doc.DocumentType != domain.DocDeliveryChallan || doc.Status != domain.StatusFinalized {
			return nil, fmt.Errorf("%w: %s is not a finalized delivery note", domain.ErrMixedDeliveryNotes, doc.DocumentNumber)
		}
		if len(sources) > 0 {
			first := sources[0]
			if doc.CustomerPartyID != first.CustomerPartyID || doc.LegalEntityID != first.LegalEntityID || doc.CurrencyCode != first.CurrencyCode {
				return nil, fmt.Errorf("%w: %s differs from %s", domain.ErrMixedDeliveryNotes, doc.DocumentNumber, first.DocumentNumber)
			}
		}
		sources = append(sources, doc)
		linesBySource = append(linesBySource, lines)
	}
	ids := make([]uuid.UUID, len(sources))
	for i, d := range sources {
		ids[i] = d.ID
	}
	var billed map[uuid.UUID]bool
	if err := s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		var err error
		billed, err = s.documents.BilledSources(ctx, ids)
		return err
	}); err != nil {
		return nil, err
	}
	for _, d := range sources {
		if billed[d.ID] {
			return nil, fmt.Errorf("%w: %s", domain.ErrDeliveryNoteAlreadyBilled, d.DocumentNumber)
		}
	}
	first := sources[0]
	target, err := s.CreateDocument(ctx, principal, CreateDocumentParams{
		LegalEntityID: first.LegalEntityID, BranchID: first.BranchID, WarehouseID: first.WarehouseID,
		CustomerPartyID: first.CustomerPartyID, DocumentType: domain.DocTaxInvoice, ReferenceDocumentID: &first.ID,
		IssueDate: s.now(), BillingAddressID: first.BillingAddressID, ShippingAddressID: first.ShippingAddressID,
		CustomerTaxRegistrationID: first.CustomerTaxRegistrationID, PlaceOfSupplyStateCode: first.PlaceOfSupplyStateCode,
		CustomerCountry: first.CustomerCountry, SupplyRegion: first.SupplyRegion,
		CustomerTaxExempt: first.CustomerTaxExempt, EquivalenceSurcharge: first.EquivalenceSurcharge,
		InvoiceLanguage: first.InvoiceLanguage, SalespersonUserID: first.SalespersonUserID, PriceListID: first.PriceListID,
		CurrencyCode: first.CurrencyCode, BaseCurrencyCode: first.BaseCurrencyCode, ExchangeRate: first.ExchangeRate, PricingMode: first.PricingMode,
		CustomerReference: first.CustomerReference, Notes: first.Notes, TermsAndConditions: first.TermsAndConditions, PaymentTermsDays: first.PaymentTermsDays,
	})
	if err != nil {
		return nil, err
	}
	for i, lines := range linesBySource {
		for _, sl := range lines {
			if _, err := s.AddLine(ctx, principal, AddLineParams{
				DocumentID: target.ID, ProductVariantID: sl.ProductVariantID, UnitID: sl.UnitID, Quantity: sl.Quantity,
				UnitPrice: sl.UnitPrice.Decimal(), LineDiscountAmount: sl.LineDiscountAmount.Decimal(), BatchCode: sl.BatchCode, SerialCode: sl.SerialCode,
			}); err != nil {
				return nil, fmt.Errorf("sales: copying line %d of %s: %w", sl.LineNumber, sources[i].DocumentNumber, err)
			}
		}
	}
	if err := s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		return s.documents.LinkSources(ctx, principal.OrganisationID, target.ID, ids)
	}); err != nil {
		return nil, err
	}
	return target, nil
}

// CancelDocument voids a mis-billed FINALIZED document: reverses its
// stock effect (StockAffecting types only — the same restocking a
// SALES_RETURN does, since "this sale is void" and "these goods came
// back" have the identical inventory consequence) and its accounting
// effect (RevenueAffecting types only — a journal with every line's
// Debit/Credit swapped from the original, same technique
// ReducesReceivable-handling already uses above, posted as its own
// entry rather than deleting/editing the original one: journal_lines
// are immutable by DB trigger, brief §7, and a real audit trail needs
// the reversal to be visible as its own event, not a silent edit).
// Uses sales.finalize — the same permission that let this document be
// finalized in the first place is what's needed to undo that.
//
// Deliberately does NOT touch any receipt/payment already recorded
// against this document (accounting.Receipt/Payment rows referencing
// it via SalesDocumentID) — whether an already-collected payment should
// be refunded, kept as store credit, or applied elsewhere is a business
// decision this method has no basis to make unilaterally. The caller
// (httpapi/frontend) surfaces that as a warning before cancelling, not
// as something this method resolves on its own.
func (s *Service) CancelDocument(ctx context.Context, principal permissions.Principal, documentID uuid.UUID) (*domain.Document, error) {
	legalEntityID, err := s.documentLegalEntity(ctx, principal.OrganisationID, documentID)
	if err != nil {
		return nil, err
	}
	if err := s.finalizePerm(ctx, principal, legalEntityID); err != nil {
		return nil, err
	}
	now := s.now()
	var doc *domain.Document
	err = s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		var err error
		doc, err = s.documents.GetByID(ctx, principal.OrganisationID, documentID)
		if err != nil {
			return err
		}
		if doc.Status != domain.StatusFinalized {
			return domain.ErrDocumentNotFinalized
		}
		lines, err := s.lines.ListByDocument(ctx, documentID)
		if err != nil {
			return err
		}

		fromChallans, err := s.documents.HasSources(ctx, documentID)
		if err != nil {
			return err
		}
		if domain.StockAffecting(doc.DocumentType) && !fromChallans {
			// The reversal of whatever finalize originally posted: a
			// document that took stock out (SALE-type movements) gets it
			// back via SALE_RETURN; one that already put it back
			// (SALES_RETURN itself, cancelled) takes it back out via SALE.
			movementType := inventorydomain.MovementSaleReturn
			if domain.MovementTypeFor(doc.DocumentType) == "SALE_RETURN" {
				movementType = inventorydomain.MovementSale
			}
			for _, line := range lines {
				params := inventoryapp.RecordMovementParams{
					WarehouseID: doc.WarehouseID, ProductVariantID: line.ProductVariantID, MovementType: movementType,
					UnitID: line.UnitID, Quantity: line.Quantity,
					ReferenceType: "sales_document", ReferenceID: &doc.ID,
					Notes: fmt.Sprintf("Cancellation of %s %s line %d", doc.DocumentType, doc.DocumentNumber, line.LineNumber),
				}
				if line.BatchCode != "" {
					batchCode := line.BatchCode
					params.BatchCode = &batchCode
				}
				if line.SerialCode != "" {
					serialCode := line.SerialCode
					params.SerialCode = &serialCode
				}
				if _, err := s.inventory.RecordMovementForOtherModule(ctx, principal.OrganisationID, principal.UserID, params); err != nil {
					return fmt.Errorf("reversing stock movement for line %d: %w", line.LineNumber, err)
				}
			}
		}

		if s.accounting != nil && domain.RevenueAffecting(doc.DocumentType) {
			// Reverses the EXACT journal finalize posted (same accounts,
			// same taxable/tax split, whichever polarity ReducesReceivable
			// already gave it) rather than reconstructing one from
			// doc.GrandTotalAmount — sales_documents doesn't store the
			// taxable/tax split at all (only the grand total), so
			// rebuilding it here would either have to re-derive tax
			// (drifting from what was actually posted if a rate changed
			// since) or lump the whole total onto Sales with no separate
			// tax line. Reversing the real journal is both simpler and
			// exact.
			if _, err := s.accounting.ReverseJournalForSourceTx(ctx, principal, "sales_document", doc.ID, "sales_document_cancellation", "Cancellation of "+doc.DocumentNumber); err != nil {
				return fmt.Errorf("reversing sale journal: %w", err)
			}
		}

		if s.verifactu != nil {
			le, err := s.organisation.GetLegalEntityForOtherModule(ctx, principal.OrganisationID, doc.LegalEntityID)
			if err != nil {
				return fmt.Errorf("sales: resolving legal entity for VERI*FACTU cancellation: %w", err)
			}
			if err := s.verifactu.RecordCancelled(ctx, verifactuapp.CancelRequest{OrganisationID: principal.OrganisationID, LegalEntityID: doc.LegalEntityID,
				SalesDocumentID: doc.ID, IssuerNIF: le.TaxID, Number: doc.DocumentNumber, IssueDate: doc.IssueDate}); err != nil {
				return fmt.Errorf("recording the VERI*FACTU cancellation: %w", err)
			}
		}
		if err := s.documents.UnlinkSources(ctx, documentID); err != nil { // release billed delivery notes
			return err
		}
		if err := s.documents.UpdateStatus(ctx, documentID, domain.StatusCancelled, &now); err != nil {
			return err
		}
		doc.Status = domain.StatusCancelled

		return s.audit.Record(ctx, audit.Entry{
			OrganisationID: principal.OrganisationID, ActorUserID: &principal.UserID, ActorType: audit.ActorUser,
			Action: "sales_document.cancelled", EntityType: "sales_document", EntityID: &doc.ID,
			AfterState: map[string]any{"document_number": doc.DocumentNumber, "document_type": string(doc.DocumentType)}, At: now,
		})
	})
	if err != nil {
		return nil, err
	}
	return doc, nil
}

// billingAddressFor returns the address to print under "Bill To": the one the caller
// chose, otherwise the customer's default billing address (then any billing address,
// then the default address). nil when the customer has none; a failure to look it up
// never blocks creating the document.
func (s *Service) billingAddressFor(ctx context.Context, principal permissions.Principal, customerID uuid.UUID, chosen *uuid.UUID) *uuid.UUID {
	if chosen != nil {
		return chosen
	}
	addrs, err := s.contacts.ListAddresses(ctx, principal, customerID)
	if err != nil {
		return nil
	}
	var anyBilling, anyDefault *uuid.UUID
	for _, a := range addrs {
		id := a.ID
		isBilling := a.AddressType == contactsdomain.AddressBilling
		switch {
		case isBilling && a.IsDefault:
			return &id
		case isBilling && anyBilling == nil:
			anyBilling = &id
		case a.IsDefault && anyDefault == nil:
			anyDefault = &id
		}
	}
	if anyBilling != nil {
		return anyBilling
	}
	return anyDefault
}

// toBase converts a document-currency amount to the company (base) currency at rate,
// rounded half-up to the base currency's minor unit. An amount already in the base
// currency is returned unchanged.
func toBase(amount money.Money, rate decimal.Decimal, base string) (decimal.Decimal, error) {
	if amount.Currency() == base {
		return amount.Decimal(), nil
	}
	m, err := money.New(amount.Decimal().Mul(rate), base)
	if err != nil {
		return decimal.Zero, err
	}
	return m.Round(money.RoundHalfUp).Decimal(), nil
}

// LastExchangeRate returns the rate most recently used for a foreign-currency document in
// currency, or nil. It needs only permission to view sales.
func (s *Service) LastExchangeRate(ctx context.Context, principal permissions.Principal, currency string) (*decimal.Decimal, error) {
	if err := s.view(ctx, principal); err != nil {
		return nil, err
	}
	var out *decimal.Decimal
	err := s.pool.RunScoped(ctx, principal.OrganisationID, func(ctx context.Context) error {
		var err error
		out, err = s.documents.LastExchangeRate(ctx, principal.OrganisationID, currency)
		return err
	})
	return out, err
}

// recordVerifactuIssued builds and appends the VERI*FACTU record for the invoice being finalized (a no-op unless the
// company has VERI*FACTU enabled). A failure aborts the finalization: an invoice must not exist without its record.
func (s *Service) recordVerifactuIssued(ctx context.Context, principal permissions.Principal, doc *domain.Document, le *orgdomain.LegalEntity,
	taxDoc *taxdomain.TaxDocument, taxLines []*taxdomain.TaxLine, components []*taxdomain.TaxComponentRow) error {
	byLine := map[uuid.UUID][]verifactudomain.TaxComponent{}
	for _, c := range components {
		byLine[c.TaxLineID] = append(byLine[c.TaxLineID], verifactudomain.TaxComponent{Type: c.ComponentType, Rate: c.Rate, Amount: c.Amount.Decimal()})
	}
	lines := make([]verifactudomain.TaxLine, 0, len(taxLines))
	for _, l := range taxLines {
		lines = append(lines, verifactudomain.TaxLine{Classification: l.Classification, Taxable: l.TaxableAmount.Decimal(), Components: byLine[l.ID]})
	}
	req := verifactuapp.IssueRequest{
		OrganisationID: principal.OrganisationID, LegalEntityID: doc.LegalEntityID, SalesDocumentID: doc.ID,
		IssuerName: le.LegalName, IssuerNIF: le.TaxID, CountryCode: le.CountryCode,
		DocumentType: string(doc.DocumentType), Number: doc.DocumentNumber, IssueDate: doc.IssueDate, CurrencyCode: doc.CurrencyCode,
		Lines: lines, GrandTotal: taxDoc.GrandTotal.Decimal(), CustomerCountry: doc.CustomerCountry,
	}
	if party, err := s.contacts.GetPartyForOtherModule(ctx, principal.OrganisationID, doc.CustomerPartyID); err == nil {
		req.CustomerName = party.LegalName
	}
	if regs, err := s.contacts.ListTaxRegistrationsForOtherModule(ctx, principal.OrganisationID, doc.CustomerPartyID); err == nil {
		for _, r := range regs {
			if doc.CustomerTaxRegistrationID != nil && r.ID == *doc.CustomerTaxRegistrationID {
				req.CustomerTaxID = r.RegistrationNumber
				break
			}
			if doc.CustomerTaxRegistrationID == nil && r.IsPrimary {
				req.CustomerTaxID = r.RegistrationNumber
			}
		}
	}
	if doc.ReferenceDocumentID != nil {
		if ref, err := s.documents.GetByID(ctx, principal.OrganisationID, *doc.ReferenceDocumentID); err == nil {
			req.ReferenceNumber = ref.DocumentNumber
			d := ref.IssueDate
			req.ReferenceDate = &d
		}
	}
	_, err := s.verifactu.RecordIssued(ctx, req)
	return err
}

// SetClock replaces the wall clock, for tests whose documents must fall in a given period.
func (s *Service) SetClock(now func() time.Time) { s.now = now }
