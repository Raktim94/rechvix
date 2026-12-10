// Package httpapi is the sales module's HTTP transport layer. Mirrors
// internal/modules/purchases/httpapi's shape.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	orgapp "rechvix/internal/modules/organisation/app"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/shopspring/decimal"

	ewaybillapp "rechvix/internal/modules/ewaybill/app"
	inventorydomain "rechvix/internal/modules/inventory/domain"
	"rechvix/internal/modules/sales/app"
	"rechvix/internal/modules/sales/domain"
	"rechvix/internal/modules/sales/printing"
	taxdomain "rechvix/internal/modules/taxation/domain"
	"rechvix/internal/platform/database"
	httpx "rechvix/internal/platform/http"
	"rechvix/internal/platform/permissions"
)

type Handlers struct {
	svc *app.Service
	// pool/ewaybill are only used by printDocument, to enrich a printed
	// invoice with its e-Way Bill number if one has been generated (a
	// printed invoice is exactly what a driver needs at a roadside check
	// — see the doc comment on printing.InvoiceData.EWBNumber). Nil-
	// guarded so a composition root that hasn't wired e-Way Bill support
	// yet still gets a working print path, just without that one line.
	pool     *database.Pool
	ewaybill *ewaybillapp.Service
}

func NewHandlers(svc *app.Service) *Handlers { return &Handlers{svc: svc} }

// WithEWayBill returns a copy of h with the e-Way Bill enrichment
// dependency wired in — a separate step, mirroring ewaybill.Service's own
// WithFreePortal pattern, so every existing NewHandlers call site keeps
// working unchanged.
func (h *Handlers) WithEWayBill(pool *database.Pool, ewaybillSvc *ewaybillapp.Service) *Handlers {
	cp := *h
	cp.pool, cp.ewaybill = pool, ewaybillSvc
	return &cp
}

func (h *Handlers) Mount(r chi.Router) {
	r.Get("/sales/documents", h.listDocuments)
	r.Post("/sales/documents", h.createDocument)
	r.Get("/sales/documents/{id}", h.getDocument)
	r.Post("/sales/documents/{id}/lines", h.addLine)
	r.Put("/sales/documents/{id}/lines/{lineId}", h.updateLine)
	r.Delete("/sales/documents/{id}/lines/{lineId}", h.deleteLine)
	r.Post("/sales/documents/{id}/finalize", h.finalizeDocument)
	r.Post("/sales/documents/{id}/convert", h.convertDocument)
	r.Post("/sales/documents/bill-delivery-notes", h.billDeliveryNotes)
	r.Post("/sales/documents/{id}/cancel", h.cancelDocument)
	r.Get("/sales/documents/{id}/print", h.printDocument)
	r.Get("/sales/documents/{id}/preview", h.previewDocument)
	r.Get("/sales/billing-lookup", h.billingLookup)
	r.Get("/sales/exchange-rate", h.lastExchangeRate)
}

func decodeJSON[T any](r *http.Request) (T, error) {
	var v T
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	err := dec.Decode(&v)
	return v, err
}

func writeServiceError(w http.ResponseWriter, r *http.Request, err error) {
	var forbidden *permissions.ErrForbidden
	switch {
	case errors.Is(err, domain.ErrNotFound):
		httpx.WriteError(w, r, httpx.NewNotFound("NOT_FOUND", "The requested resource was not found."))
	case errors.Is(err, domain.ErrExchangeRateRequired):
		httpx.WriteError(w, r, httpx.NewBadRequest("EXCHANGE_RATE_REQUIRED", "Enter the exchange rate for this invoice currency (how many units of your company currency equal one unit of it)."))
	case errors.Is(err, domain.ErrUnknownCurrency):
		httpx.WriteError(w, r, httpx.NewBadRequest("UNKNOWN_CURRENCY", "That currency code is not recognised."))
	case errors.Is(err, domain.ErrBaseCurrencyMismatch):
		httpx.WriteError(w, r, httpx.NewBadRequest("BASE_CURRENCY_MISMATCH", "The base currency must be your company's currency."))
	case errors.Is(err, domain.ErrInvalidInvoiceLanguage):
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_INVOICE_LANGUAGE", "That invoice language is not supported. Choose English, Spanish, French, German, Italian, Portuguese, Dutch or Hindi (browser print)."))
	case errors.Is(err, domain.ErrInvalidDocumentType):
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_DOCUMENT_TYPE", "That is not a recognized sales document type."))
	case errors.Is(err, domain.ErrDocumentNotDraft):
		httpx.WriteError(w, r, httpx.NewConflict("DOCUMENT_NOT_DRAFT", "This document is not in DRAFT status and cannot be modified or finalized again."))
	case errors.Is(err, domain.ErrDocumentNotFinalized):
		httpx.WriteError(w, r, httpx.NewConflict("DOCUMENT_NOT_FINALIZED", "Only a FINALIZED document can be converted or cancelled."))
	case errors.Is(err, domain.ErrEmptyDocument):
		httpx.WriteError(w, r, httpx.NewConflict("EMPTY_DOCUMENT", "A document needs at least one line before it can be finalized."))
	case errors.Is(err, domain.ErrZeroValueDocument):
		httpx.WriteError(w, r, httpx.NewConflict("ZERO_VALUE_DOCUMENT", "This document's total is zero. Check that every item has a price, then try again."))
	case errors.Is(err, domain.ErrDuplicateNumber):
		httpx.WriteError(w, r, httpx.NewConflict("DUPLICATE_NUMBER", "That document number is already in use."))
	case errors.Is(err, domain.ErrReturnQuantityExceedsSource):
		httpx.WriteError(w, r, httpx.NewBadRequest("RETURN_QUANTITY_EXCEEDS_SOURCE", "You can't return more of an item than was on the original document."))
	case errors.Is(err, taxdomain.ErrUnsupportedTaxCase):
		httpx.WriteError(w, r, httpx.NewBadRequest("TAX_CASE_NOT_SUPPORTED", "This sale can't be taxed yet: "+taxdomain.UserMessage(err)+"."))
	case errors.Is(err, taxdomain.ErrInvalidTaxInput):
		httpx.WriteError(w, r, httpx.NewBadRequest("TAX_DETAILS_INVALID", "The tax details need attention: "+taxdomain.UserMessage(err)+"."))
	case errors.Is(err, taxdomain.ErrRateNotConfigured):
		httpx.WriteError(w, r, httpx.NewBadRequest("TAX_RATE_NOT_CONFIGURED", "One or more items on this document don't have a GST rate set up for their HSN/SAC code yet. Add a tax rate for it under GST / Tax, then try again."))
	case errors.Is(err, inventorydomain.ErrInsufficientStock):
		httpx.WriteError(w, r, httpx.NewConflict("INSUFFICIENT_STOCK", "There isn't enough stock on hand for one or more items on this document. Record a purchase or stock adjustment first, then try again."))
	case errors.As(err, &forbidden):
		httpx.WriteError(w, r, httpx.NewForbidden("FORBIDDEN", "You do not have permission to perform this action."))
	default:
		httpx.WriteError(w, r, &httpx.AppError{Status: http.StatusInternalServerError, Code: "INTERNAL_ERROR", Message: "An unexpected error occurred.", Cause: err})
	}
}

func principal(r *http.Request) permissions.Principal {
	p, _ := httpx.PrincipalFromContext(r.Context())
	return p
}

type createDocumentRequest struct {
	LegalEntityID             uuid.UUID  `json:"legal_entity_id"`
	BranchID                  uuid.UUID  `json:"branch_id"`
	WarehouseID               uuid.UUID  `json:"warehouse_id"`
	CustomerPartyID           uuid.UUID  `json:"customer_party_id"`
	DocumentType              string     `json:"document_type"`
	ReferenceDocumentID       *uuid.UUID `json:"reference_document_id"`
	IssueDate                 *time.Time `json:"issue_date"`
	DueDate                   *time.Time `json:"due_date"`
	SupplyDate                *time.Time `json:"supply_date"`
	BillingAddressID          *uuid.UUID `json:"billing_address_id"`
	ShippingAddressID         *uuid.UUID `json:"shipping_address_id"`
	CustomerTaxRegistrationID *uuid.UUID `json:"customer_tax_registration_id"`
	PlaceOfSupplyStateCode    string     `json:"place_of_supply_state_code"`
	CustomerCountry           string     `json:"customer_country"`
	SupplyRegion              string     `json:"supply_region"`
	CustomerTaxExempt         bool       `json:"customer_tax_exempt"`
	EquivalenceSurcharge      bool       `json:"equivalence_surcharge"`
	InvoiceLanguage           string     `json:"invoice_language"`
	SalespersonUserID         *uuid.UUID `json:"salesperson_user_id"`
	PriceListID               *uuid.UUID `json:"price_list_id"`
	CurrencyCode              string     `json:"currency_code"`
	BaseCurrencyCode          string     `json:"base_currency_code"`
	ExchangeRate              string     `json:"exchange_rate"`
	PricingMode               string     `json:"pricing_mode"`
	CustomerReference         string     `json:"customer_reference"`
	Transporter               string     `json:"transporter"`
	VehicleNumber             string     `json:"vehicle_number"`
	ShippingTerms             string     `json:"shipping_terms"`
	Notes                     string     `json:"notes"`
	TermsAndConditions        string     `json:"terms_and_conditions"`
	PaymentTermsDays          int        `json:"payment_terms_days"`
}

func (h *Handlers) createDocument(w http.ResponseWriter, r *http.Request) {
	req, err := decodeJSON[createDocumentRequest](r)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_BODY", "Request body is malformed."))
		return
	}
	var issueDate time.Time
	if req.IssueDate != nil {
		issueDate = *req.IssueDate
	}
	exchangeRate := decimal.NewFromInt(1)
	if req.ExchangeRate != "" {
		exchangeRate, err = decimal.NewFromString(req.ExchangeRate)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_EXCHANGE_RATE", "exchange_rate must be a decimal string."))
			return
		}
	}
	d, err := h.svc.CreateDocument(r.Context(), principal(r), app.CreateDocumentParams{
		LegalEntityID: req.LegalEntityID, BranchID: req.BranchID, WarehouseID: req.WarehouseID,
		CustomerPartyID: req.CustomerPartyID, DocumentType: domain.DocumentType(req.DocumentType),
		ReferenceDocumentID: req.ReferenceDocumentID, IssueDate: issueDate, DueDate: req.DueDate, SupplyDate: req.SupplyDate,
		BillingAddressID: req.BillingAddressID, ShippingAddressID: req.ShippingAddressID,
		CustomerTaxRegistrationID: req.CustomerTaxRegistrationID, PlaceOfSupplyStateCode: req.PlaceOfSupplyStateCode,
		CustomerCountry: req.CustomerCountry, SupplyRegion: req.SupplyRegion,
		CustomerTaxExempt: req.CustomerTaxExempt, EquivalenceSurcharge: req.EquivalenceSurcharge, InvoiceLanguage: req.InvoiceLanguage,
		SalespersonUserID: req.SalespersonUserID, PriceListID: req.PriceListID, CurrencyCode: req.CurrencyCode,
		BaseCurrencyCode: req.BaseCurrencyCode, ExchangeRate: exchangeRate, PricingMode: taxdomain.PricingMode(req.PricingMode),
		CustomerReference: req.CustomerReference, Transporter: req.Transporter, VehicleNumber: req.VehicleNumber,
		ShippingTerms: req.ShippingTerms, Notes: req.Notes, TermsAndConditions: req.TermsAndConditions,
		PaymentTermsDays: req.PaymentTermsDays,
	})
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, d)
}

func (h *Handlers) getDocument(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	doc, lines, err := h.svc.GetDocument(r.Context(), principal(r), id)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"document": doc, "lines": lines, "line_names": h.svc.LineProductNames(r.Context(), principal(r), lines)})
}

func (h *Handlers) listDocuments(w http.ResponseWriter, r *http.Request) {
	var docType *domain.DocumentType
	if q := r.URL.Query().Get("document_type"); q != "" {
		t := domain.DocumentType(q)
		docType = &t
	}
	var legalEntityID *uuid.UUID
	if q := r.URL.Query().Get("legal_entity_id"); q != "" {
		id, err := uuid.Parse(q)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_LEGAL_ENTITY_ID", "legal_entity_id must be a UUID."))
			return
		}
		legalEntityID = &id
	}
	list, err := h.svc.ListDocuments(r.Context(), principal(r), docType, legalEntityID)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"documents": list})
}

type addLineRequest struct {
	ProductVariantID   uuid.UUID `json:"product_variant_id"`
	UnitID             uuid.UUID `json:"unit_id"`
	Quantity           string    `json:"quantity"`
	UnitPrice          string    `json:"unit_price"`
	LineDiscountAmount string    `json:"line_discount_amount"`
	BatchCode          string    `json:"batch_code"`
	SerialCode         string    `json:"serial_code"`
}

func (h *Handlers) addLine(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	req, err := decodeJSON[addLineRequest](r)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_BODY", "Request body is malformed."))
		return
	}
	qty, err := decimal.NewFromString(req.Quantity)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_QUANTITY", "quantity must be a decimal string."))
		return
	}
	price, err := decimal.NewFromString(req.UnitPrice)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_UNIT_PRICE", "unit_price must be a decimal string."))
		return
	}
	discount := decimal.Zero
	if req.LineDiscountAmount != "" {
		discount, err = decimal.NewFromString(req.LineDiscountAmount)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_DISCOUNT", "line_discount_amount must be a decimal string."))
			return
		}
	}
	line, err := h.svc.AddLine(r.Context(), principal(r), app.AddLineParams{
		DocumentID: id, ProductVariantID: req.ProductVariantID, UnitID: req.UnitID,
		Quantity: qty, UnitPrice: price, LineDiscountAmount: discount,
		BatchCode: req.BatchCode, SerialCode: req.SerialCode,
	})
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, line)
}

type updateLineRequest struct {
	Quantity           string `json:"quantity"`
	UnitPrice          string `json:"unit_price"`
	LineDiscountAmount string `json:"line_discount_amount"`
}

func (h *Handlers) updateLine(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	lineID, err := uuid.Parse(chi.URLParam(r, "lineId"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "lineId must be a UUID."))
		return
	}
	req, err := decodeJSON[updateLineRequest](r)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_BODY", "Request body is malformed."))
		return
	}
	qty, err := decimal.NewFromString(req.Quantity)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_QUANTITY", "quantity must be a decimal string."))
		return
	}
	price, err := decimal.NewFromString(req.UnitPrice)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_UNIT_PRICE", "unit_price must be a decimal string."))
		return
	}
	discount := decimal.Zero
	if req.LineDiscountAmount != "" {
		discount, err = decimal.NewFromString(req.LineDiscountAmount)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_DISCOUNT", "line_discount_amount must be a decimal string."))
			return
		}
	}
	line, err := h.svc.UpdateLine(r.Context(), principal(r), app.UpdateLineParams{
		DocumentID: id, LineID: lineID, Quantity: qty, UnitPrice: price, LineDiscountAmount: discount,
	})
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, line)
}

func (h *Handlers) deleteLine(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	lineID, err := uuid.Parse(chi.URLParam(r, "lineId"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "lineId must be a UUID."))
		return
	}
	if err := h.svc.DeleteLine(r.Context(), principal(r), id, lineID); err != nil {
		writeServiceError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) finalizeDocument(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	doc, err := h.svc.FinalizeDocument(r.Context(), principal(r), id)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, doc)
}

type convertDocumentRequest struct {
	TargetType string `json:"target_type"`
	// LineQuantities is optional — see Service.ConvertDocument's own doc
	// comment: omitted/empty copies every source line at full quantity
	// (unchanged from before this field existed); keyed by source line
	// id, it restricts and rescales the copy to a partial return.
	LineQuantities map[uuid.UUID]string `json:"line_quantities"`
}

func (h *Handlers) convertDocument(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	req, err := decodeJSON[convertDocumentRequest](r)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_BODY", "Request body is malformed."))
		return
	}
	var lineQuantities map[uuid.UUID]decimal.Decimal
	if len(req.LineQuantities) > 0 {
		lineQuantities = make(map[uuid.UUID]decimal.Decimal, len(req.LineQuantities))
		for lineID, qtyStr := range req.LineQuantities {
			qty, err := decimal.NewFromString(qtyStr)
			if err != nil {
				httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_QUANTITY", "Every line_quantities value must be a decimal string."))
				return
			}
			lineQuantities[lineID] = qty
		}
	}
	target, err := h.svc.ConvertDocument(r.Context(), principal(r), id, domain.DocumentType(req.TargetType), lineQuantities)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, target)
}

func (h *Handlers) cancelDocument(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	doc, err := h.svc.CancelDocument(r.Context(), principal(r), id)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, doc)
}

// lastExchangeRate returns the rate last used for a foreign-currency invoice in ?currency=,
// to pre-fill the next one: {"currency":"USD","rate":"83.5"} or rate null when there is none.
func (h *Handlers) lastExchangeRate(w http.ResponseWriter, r *http.Request) {
	currency := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("currency")))
	rate, err := h.svc.LastExchangeRate(r.Context(), principal(r), currency)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	var out *string
	if rate != nil {
		v := rate.String()
		out = &v
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"currency": currency, "rate": out})
}

// printDocument renders a finalized document to PDF. ?template= selects
// the layout (brief §19); defaults to the A4 GST invoice. ?theme= selects
// the visual design (font/color/border treatment, orthogonal to
// template); defaults to the original look (ThemeClassic) so an existing
// bookmarked/saved print URL with no ?theme= renders exactly as before
// themes existed. An unrecognized theme value also falls back to
// ThemeClassic (printing.styleFor's own default case) rather than
// erroring — same "never block the invoice a shop owner needs right now"
// principle as enrichWithEWayBill below.
func (h *Handlers) printDocument(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "id must be a UUID."))
		return
	}
	tpl := printing.Template(r.URL.Query().Get("template"))
	if tpl == "" {
		tpl = printing.TemplateA4GSTInvoice
	}
	theme := printing.Theme(r.URL.Query().Get("theme"))
	if theme == "" {
		theme = printing.ThemeClassic
	}
	lang := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("lang")))
	if !orgapp.ValidInvoiceLanguage(lang) {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_INVOICE_LANGUAGE", "lang must be one of en, es, fr, de, it, pt, nl, hi."))
		return
	}
	data, err := h.svc.BuildInvoiceDataInLanguage(r.Context(), principal(r), id, lang)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	h.enrichWithEWayBill(r.Context(), principal(r).OrganisationID, id, data)
	if label := copyLabel(r.URL.Query().Get("copy")); label != "" {
		data.DocumentTypeLabel = strings.TrimSpace(data.DocumentTypeLabel + " (" + label + ")")
	}
	if r.URL.Query().Get("format") == "html" || printing.NeedsBrowserPrint(*data) {
		body, err := printing.RenderHTML(tpl, *data)
		if err != nil {
			httpx.WriteError(w, r, &httpx.AppError{Status: 500, Code: "RENDER_FAILED", Message: "Could not render the invoice.", Cause: err})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("Content-Security-Policy", printing.HTMLContentSecurityPolicy(body))
		_, _ = w.Write(body)
		return
	}
	pdfBytes, err := printing.RenderPDF(tpl, theme, *data)
	if err != nil {
		httpx.WriteError(w, r, &httpx.AppError{Status: http.StatusInternalServerError, Code: "RENDER_FAILED", Message: "Could not render the document.", Cause: err})
		return
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(pdfBytes)
}

// enrichWithEWayBill best-effort-populates data.EWBNumber/EWBValidUntil
// from any e-Way Bill record generated for this document. Never fails
// the print itself — an invoice a shop owner needs right now to hand a
// driver must still render even if the e-Way Bill lookup errors for some
// unrelated reason; the printed invoice just won't carry the EWB number
// in that case, same "degrade, don't block" principle BuildInvoiceData
// itself uses for PreviousBalance.
func (h *Handlers) enrichWithEWayBill(ctx context.Context, orgID, documentID uuid.UUID, data *printing.InvoiceData) {
	if h.ewaybill == nil || h.pool == nil {
		return
	}
	_ = h.pool.RunScoped(ctx, orgID, func(ctx context.Context) error {
		rec, err := h.ewaybill.GetRecordForDocument(ctx, orgID, documentID)
		if err != nil || rec == nil || rec.EWBNumber == nil {
			return nil
		}
		data.EWBNumber = *rec.EWBNumber
		data.EWBValidUntil = rec.ValidUntil
		return nil
	})
}

// billingLookup is the sales-screen search endpoint (brief §24/§25):
// product search + stock + price in one call.
func (h *Handlers) billingLookup(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	var warehouseID, priceListID *uuid.UUID
	if v := r.URL.Query().Get("warehouse_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_WAREHOUSE_ID", "warehouse_id must be a UUID."))
			return
		}
		warehouseID = &id
	}
	if v := r.URL.Query().Get("price_list_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_PRICE_LIST_ID", "price_list_id must be a UUID."))
			return
		}
		priceListID = &id
	}
	// 30, not 10: an empty q browses the whole active catalogue (ILIKE
	// '%%' matches everything, see SearchByName) rather than only ever
	// searching — a shop with a few hundred products needs more than 10
	// rows to actually be "browsable" in the scrollable results panel.
	results, err := h.svc.BillingLookup(r.Context(), principal(r), q, warehouseID, priceListID, 30)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	if v := r.URL.Query().Get("document_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_ID", "document_id must be a UUID."))
			return
		}
		doc, _, err := h.svc.GetDocument(r.Context(), principal(r), id)
		if err != nil {
			writeServiceError(w, r, err)
			return
		}
		for i := range results {
			price := results[i].UnitPrice
			if price == nil || price.Currency() == doc.CurrencyCode {
				continue
			}
			converted, err := app.BillingPriceInDocumentCurrency(*price, doc)
			if err != nil {
				httpx.WriteError(w, r, httpx.NewBadRequest("PRICE_CURRENCY_MISMATCH", err.Error()))
				return
			}
			results[i].UnitPrice = &converted
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"results": results})
}

type billDeliveryNotesRequest struct {
	DocumentIDs []uuid.UUID `json:"document_ids"`
}

// billDeliveryNotes creates one draft invoice covering several finalized delivery notes.
func (h *Handlers) billDeliveryNotes(w http.ResponseWriter, r *http.Request) {
	req, err := decodeJSON[billDeliveryNotesRequest](r)
	if err != nil {
		httpx.WriteError(w, r, httpx.NewBadRequest("INVALID_BODY", "Request body is malformed."))
		return
	}
	target, err := h.svc.ConvertDeliveryNotes(r.Context(), principal(r), req.DocumentIDs)
	switch {
	case errors.Is(err, domain.ErrDeliveryNoteAlreadyBilled):
		httpx.WriteError(w, r, httpx.NewConflict("ALREADY_BILLED", err.Error()))
		return
	case errors.Is(err, domain.ErrMixedDeliveryNotes):
		httpx.WriteError(w, r, httpx.NewBadRequest("CANNOT_COMBINE", err.Error()))
		return
	case err != nil:
		writeServiceError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"document": target})
}

// copyLabel maps the print menu's "copy" choice to the wording printed beside the document title. Only these three values
// are accepted (anything else prints no label), so the query string can never inject text into a printed invoice.
func copyLabel(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "original":
		return "Original for recipient"
	case "duplicate":
		return "Duplicate for transporter"
	case "triplicate":
		return "Triplicate for supplier"
	}
	return ""
}
