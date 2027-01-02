package mcphttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"
)

const invoiceScopes = "invoices:write, products:read, customers:read"

// me is the part of GET /me the write tools need.
type me struct {
	OrganisationID uuid.UUID `json:"organisation_id"`
	Currency       string    `json:"default_currency_code"`
	Companies      []company `json:"companies"`
}

type company struct {
	ID           uuid.UUID `json:"id"`
	LegalName    string    `json:"legal_name"`
	CountryCode  string    `json:"country_code"`
	BaseCurrency string    `json:"base_currency_code"`
}

// place is where a new sales document is raised from.
type place struct {
	company            company
	branch, warehouse  uuid.UUID
	gstState, language string
}

func (c *client) whoami(ctx context.Context) (me, error) {
	var m me
	_, err := c.get(ctx, "/me", &m)
	return m, err
}

func pickCompany(companies []company, id string) (company, error) {
	var names []string
	for _, co := range companies {
		if co.ID.String() == id || (id == "" && len(companies) == 1) {
			return co, nil
		}
		names = append(names, co.LegalName+" = "+co.ID.String())
	}
	return company{}, fmt.Errorf("pass company_id, one of: %s", strings.Join(names, "; "))
}

// place reads the company's first active branch and warehouse, as the billing screen does. The REST endpoints for these
// need settings.view, which no API-key scope grants; creating the document still checks the key may bill this company.
func (c *client) place(ctx context.Context, companyID string) (place, error) {
	m, err := c.whoami(ctx)
	if err != nil {
		return place{}, err
	}
	var p place
	if p.company, err = pickCompany(m.Companies, companyID); err != nil {
		return place{}, err
	}
	err = c.pool.RunScoped(ctx, m.OrganisationID, func(ctx context.Context) error {
		return c.pool.Q(ctx).QueryRow(ctx, `
			SELECT b.id, w.id, COALESCE(le.gst_state_code, ''), COALESCE(le.invoice_language, '')
			FROM legal_entities le
			JOIN branches b ON b.legal_entity_id = le.id AND b.status = 'ACTIVE'
			JOIN warehouses w ON w.branch_id = b.id AND w.status = 'ACTIVE'
			WHERE le.id = $1 AND le.organisation_id = $2
			ORDER BY b.created_at, w.created_at LIMIT 1`, p.company.ID, m.OrganisationID).
			Scan(&p.branch, &p.warehouse, &p.gstState, &p.language)
	})
	if err != nil {
		return place{}, fmt.Errorf("this company needs a branch and a warehouse before billing: %w", err)
	}
	return p, nil
}

func amount(a args, name string, mustBePositive bool) (string, error) {
	v := a.text(name)
	d, err := decimal.NewFromString(v)
	if err != nil || d.IsNegative() || (mustBePositive && !d.IsPositive()) {
		return "", fmt.Errorf("%s must be a number like 12.50, got %q", name, v)
	}
	return d.String(), nil
}

func idArg(a args, name string) (string, error) {
	id, err := uuid.Parse(a.text(name))
	if err != nil {
		return "", fmt.Errorf("%s must be an id returned by a search tool", name)
	}
	return id.String(), nil
}

// line turns one requested item into the body of POST /sales/documents/{id}/lines, without writing anything.
func (c *client) line(ctx context.Context, item args, priceList string) (object, error) {
	productID, err := idArg(item, "product_id")
	if err != nil {
		return nil, err
	}
	qty, err := amount(item, "quantity", true)
	if err != nil {
		return nil, err
	}
	var product struct {
		Name      string
		BaseUOMID uuid.UUID
	}
	if _, err := c.get(ctx, "/catalogue/products/"+productID, &product); err != nil {
		return nil, err
	}
	var variants struct {
		Variants []struct{ ID uuid.UUID } `json:"variants"`
	}
	if _, err := c.get(ctx, "/catalogue/products/"+productID+"/variants", &variants); err != nil {
		return nil, err
	}
	if len(variants.Variants) == 0 {
		return nil, fmt.Errorf("%s has no variant; open it once in Rechvix", product.Name)
	}
	variant := variants.Variants[0].ID
	price, discount := "", "0"
	if item.text("discount") != "" {
		if discount, err = amount(item, "discount", false); err != nil {
			return nil, err
		}
	}
	if item.text("unit_price") != "" {
		if price, err = amount(item, "unit_price", false); err != nil {
			return nil, err
		}
	} else if priceList != "" {
		var found struct {
			Price struct {
				Amount string `json:"amount"`
			}
		}
		q := url.Values{"variant_id": {variant.String()}, "unit_id": {product.BaseUOMID.String()}}
		if _, err := c.get(ctx, "/pricing/price-lists/"+priceList+"/resolve?"+q.Encode(), &found); err == nil {
			price = found.Price.Amount
		}
	}
	if price == "" {
		return nil, fmt.Errorf("no sale price found for %s: pass unit_price", product.Name)
	}
	return object{"product_variant_id": variant, "unit_id": product.BaseUOMID, "quantity": qty,
		"unit_price": price, "line_discount_amount": discount}, nil
}

func (c *client) defaultPriceList(ctx context.Context, currency string) string {
	var lists struct {
		PriceLists []struct {
			ID           uuid.UUID
			CurrencyCode string
			IsDefault    bool
		} `json:"price_lists"`
	}
	if _, err := c.get(ctx, "/pricing/price-lists", &lists); err != nil {
		return ""
	}
	id := ""
	for _, l := range lists.PriceLists {
		if l.CurrencyCode == currency && (l.IsDefault || id == "") {
			id = l.ID.String()
		}
	}
	return id
}

func (c *client) placeOfSupply(ctx context.Context, customerID, fallback string) string {
	var regs struct {
		TaxRegistrations []struct {
			StateCode string
			IsPrimary bool
		} `json:"tax_registrations"`
	}
	if _, err := c.get(ctx, "/contacts/parties/"+customerID+"/tax-registrations", &regs); err == nil {
		state := ""
		for _, r := range regs.TaxRegistrations {
			if r.StateCode != "" && (r.IsPrimary || state == "") {
				state = r.StateCode
			}
		}
		if state != "" {
			return state
		}
	}
	if fallback != "" {
		return fallback
	}
	return "00"
}

func createInvoice(ctx context.Context, c *client, a args) (string, error) {
	customerID, err := idArg(a, "customer_id")
	if err != nil {
		return "", err
	}
	var items []args
	raw, _ := json.Marshal(a["items"])
	if err := json.Unmarshal(raw, &items); err != nil || len(items) == 0 {
		return "", errors.New("items must be a non-empty list of {product_id, quantity}")
	}
	p, err := c.place(ctx, a.text("company_id"))
	if err != nil {
		return "", err
	}
	currency, rate := strings.ToUpper(a.text("currency")), "1"
	if currency == "" {
		currency = p.company.BaseCurrency
	}
	priceList := ""
	if currency == p.company.BaseCurrency {
		priceList = c.defaultPriceList(ctx, currency)
	} else if rate, err = amount(a, "exchange_rate", true); err != nil {
		return "", err
	}
	// Check every line before creating anything, so a bad item does not leave a half-made draft.
	lines := make([]object, len(items))
	for i, item := range items {
		if lines[i], err = c.line(ctx, item, priceList); err != nil {
			return "", fmt.Errorf("item %d: %w", i+1, err)
		}
	}
	docType := strings.ToUpper(a.text("document_type"))
	if docType == "" {
		docType = "TAX_INVOICE"
	}
	pricing := "EXCLUSIVE"
	if a.flag("prices_include_tax") {
		pricing = "INCLUSIVE"
	}
	body := object{
		"legal_entity_id": p.company.ID, "branch_id": p.branch, "warehouse_id": p.warehouse,
		"customer_party_id": customerID, "document_type": docType, "currency_code": currency,
		"base_currency_code": p.company.BaseCurrency, "exchange_rate": rate, "pricing_mode": pricing,
		"invoice_language": p.language, "notes": a.text("notes"),
	}
	if p.company.CountryCode == "IN" {
		state := a.text("place_of_supply_state_code")
		if state == "" {
			state = c.placeOfSupply(ctx, customerID, p.gstState)
		}
		body["place_of_supply_state_code"] = state
	} else {
		body["customer_country"] = a.text("customer_country")
		body["supply_region"] = a.text("supply_region")
	}
	if days := a.text("payment_terms_days"); days != "" {
		n, err := decimal.NewFromString(days)
		if err != nil || !n.IsInteger() || n.IsNegative() || n.GreaterThan(decimal.NewFromInt(3650)) {
			return "", errors.New("payment_terms_days must be a whole number of days")
		}
		body["payment_terms_days"] = n.IntPart()
		body["due_date"] = time.Now().UTC().AddDate(0, 0, int(n.IntPart())).Format(time.RFC3339)
	}
	var doc struct{ ID uuid.UUID }
	if _, err := c.post(ctx, "/sales/documents", body, &doc); err != nil {
		return "", err
	}
	for i, line := range lines {
		if _, err := c.post(ctx, "/sales/documents/"+doc.ID.String()+"/lines", line, nil); err != nil {
			return "", fmt.Errorf("draft %s was created but item %d failed (add it with add_invoice_line, do not create another invoice): %w", doc.ID, i+1, err)
		}
	}
	return c.draft(ctx, doc.ID.String())
}

func (c *client) draft(ctx context.Context, id string) (string, error) {
	raw, err := c.get(ctx, "/sales/documents/"+id, nil)
	if err != nil {
		return "", err
	}
	return "DRAFT saved. Tax and grand total are calculated when it is finalized. Show the customer, lines and prices " +
		"to the user and call finalize_invoice only after they confirm.\n" + string(raw), nil
}

func addLine(ctx context.Context, c *client, a args) (string, error) {
	id, err := idArg(a, "invoice_id")
	if err != nil {
		return "", err
	}
	var doc struct {
		Document struct{ CurrencyCode, BaseCurrencyCode string } `json:"document"`
	}
	if _, err := c.get(ctx, "/sales/documents/"+id, &doc); err != nil {
		return "", err
	}
	priceList := ""
	if doc.Document.CurrencyCode == doc.Document.BaseCurrencyCode {
		priceList = c.defaultPriceList(ctx, doc.Document.CurrencyCode)
	}
	line, err := c.line(ctx, a, priceList)
	if err != nil {
		return "", err
	}
	if _, err := c.post(ctx, "/sales/documents/"+id+"/lines", line, nil); err != nil {
		return "", err
	}
	return c.draft(ctx, id)
}

func removeLine(ctx context.Context, c *client, a args) (string, error) {
	id, err := idArg(a, "invoice_id")
	if err != nil {
		return "", err
	}
	line, err := idArg(a, "line_id")
	if err != nil {
		return "", err
	}
	if _, err := c.do(ctx, "DELETE", "/sales/documents/"+id+"/lines/"+line, nil); err != nil {
		return "", err
	}
	return c.draft(ctx, id)
}

func finalizeInvoice(ctx context.Context, c *client, a args) (string, error) {
	id, err := idArg(a, "invoice_id")
	if err != nil {
		return "", err
	}
	raw, err := c.post(ctx, "/sales/documents/"+id+"/finalize", nil, nil)
	var apiErr *apiError
	if errors.As(err, &apiErr) && strings.Contains(apiErr.body, "INSUFFICIENT_STOCK") {
		err = fmt.Errorf("%w (the draft is kept: record the purchase or a stock adjustment in Rechvix, then finalize this same draft)", err)
	}
	return string(raw), err
}

func recordReceipt(ctx context.Context, c *client, a args) (string, error) {
	id, err := idArg(a, "invoice_id")
	if err != nil {
		return "", err
	}
	value, err := amount(a, "amount", true)
	if err != nil {
		return "", err
	}
	var doc struct {
		Document struct {
			CustomerPartyID uuid.UUID
			Status          string
		} `json:"document"`
	}
	if _, err := c.get(ctx, "/sales/documents/"+id, &doc); err != nil {
		return "", err
	}
	if doc.Document.Status != "FINALIZED" {
		return "", errors.New("a payment can only be recorded against a finalized invoice")
	}
	ref := a.text("client_ref")
	if ref == "" {
		return "", errors.New("client_ref is required")
	}
	raw, err := c.post(ctx, "/accounting/receipts", object{
		"party_id": doc.Document.CustomerPartyID, "sales_document_id": id, "amount": value,
		"method": strings.ToUpper(a.text("method")), "reference_number": a.text("reference"), "client_ref": ref,
	}, nil)
	return string(raw), err
}

func createContact(ctx context.Context, c *client, a args) (string, error) {
	m, err := c.whoami(ctx)
	if err != nil {
		return "", err
	}
	kind := strings.ToUpper(a.text("type"))
	if kind == "" {
		kind = "CUSTOMER"
	}
	raw, err := c.post(ctx, "/contacts/parties", object{
		"party_type": kind, "legal_name": a.text("name"), "phone": a.text("phone"), "email": a.text("email"),
		"currency_code": m.Currency, "notes": a.text("notes"),
	}, nil)
	return string(raw), err
}

func createProduct(ctx context.Context, c *client, a args) (string, error) {
	m, err := c.whoami(ctx)
	if err != nil {
		return "", err
	}
	price := ""
	if a.text("sale_price") != "" {
		if price, err = amount(a, "sale_price", false); err != nil {
			return "", err
		}
	}
	var at place
	noStock := a.flag("sell_without_stock")
	if noStock {
		// Resolved before anything is written, so a missing company_id does not leave a half-made product.
		if at, err = c.place(ctx, a.text("company_id")); err != nil {
			return "", err
		}
	}
	type unit struct {
		ID   uuid.UUID
		Code string
	}
	var units struct {
		Units []unit `json:"units_of_measure"`
	}
	if _, err := c.get(ctx, "/catalogue/units", &units); err != nil {
		return "", err
	}
	if len(units.Units) == 0 {
		if _, err := c.post(ctx, "/catalogue/units/ensure-default", object{}, &units); err != nil {
			return "", err
		}
	}
	want := strings.ToUpper(a.text("unit"))
	if want == "" {
		want = "PCS"
	}
	var chosen uuid.UUID
	var codes []string
	for _, u := range units.Units {
		codes = append(codes, u.Code)
		if strings.EqualFold(u.Code, want) {
			chosen = u.ID
		}
	}
	if chosen == uuid.Nil {
		return "", fmt.Errorf("unknown unit %q, one of: %s", want, strings.Join(codes, ", "))
	}
	taxCode := a.text("tax_code")
	if taxCode == "" && len(m.Companies) > 0 && m.Companies[0].CountryCode != "IN" {
		taxCode = "STANDARD"
	}
	var product struct{ ID uuid.UUID }
	if _, err := c.post(ctx, "/catalogue/products", object{
		"base_uom_id": chosen, "name": a.text("name"), "description": a.text("description"), "hsn_sac_code": taxCode,
	}, &product); err != nil {
		return "", err
	}
	var variant struct{ ID uuid.UUID }
	id := product.ID.String()
	if _, err := c.post(ctx, "/catalogue/variants", object{
		"product_id": product.ID, "sku_code": "SKU-" + strings.ToUpper(id[len(id)-12:]), "attributes": object{},
	}, &variant); err != nil {
		return "", fmt.Errorf("product %s was created without a variant: %w", id, err)
	}
	if price != "" {
		var list struct{ ID uuid.UUID }
		_, err := c.post(ctx, "/pricing/price-lists/ensure-default", object{"currency_code": m.Currency}, &list)
		if err == nil {
			_, err = c.post(ctx, "/pricing/price-lists/"+list.ID.String()+"/items", object{
				"product_variant_id": variant.ID, "unit_id": chosen, "amount": price, "currency_code": m.Currency,
			}, nil)
		}
		if err != nil {
			return "", fmt.Errorf("product %s was created but its price was not saved (do not create it again): %w", id, err)
		}
	}
	if noStock {
		if _, err := c.do(ctx, "PUT", "/inventory/policies", object{
			"warehouse_id": at.warehouse, "product_variant_id": variant.ID,
			"reorder_level": "0", "safety_stock": "0", "allow_negative_stock": true,
		}); err != nil {
			return "", fmt.Errorf("product %s was created but still needs stock to be billed (do not create it again): %w", id, err)
		}
	}
	out, err := json.Marshal(object{"product_id": id, "name": a.text("name"), "tax_code": taxCode, "sale_price": price})
	return string(out), err
}

func writeTools() []tool {
	itemProps := object{
		"product_id": str("from search_products"), "quantity": str("e.g. 2"),
		"unit_price": str("optional; the product's sale price is used when omitted"), "discount": str("optional amount off this line"),
	}
	lineProps := object{"invoice_id": str("draft invoice id")}
	for k, v := range itemProps {
		lineProps[k] = v
	}
	tools := []tool{
		{name: "create_contact", scopes: "customers:write", required: []string{"name"}, run: createContact,
			description: "Add a customer or supplier. Search first so the same one is not added twice.",
			props: object{"name": str("legal or business name"), "type": str("CUSTOMER (default), SUPPLIER or BOTH"),
				"phone": str("phone"), "email": str("email"), "notes": str("notes")}},
		{name: "create_product", scopes: "products:write", required: []string{"name"}, run: createProduct,
			description: "Add a product or service with its sale price. Search first.",
			props: object{"name": str("name"), "sale_price": str("price before tax"), "unit": str("unit code, default PCS"),
				"tax_code":    str("India: HSN/SAC code. Elsewhere: STANDARD (default), RATE:10, ZERO or EXEMPT"),
				"description": str("description"), "company_id": str("only with sell_without_stock and several companies"),
				"sell_without_stock": boolean("true for services or items whose stock is not counted; otherwise it needs stock before it can be billed")}},
		{name: "create_invoice", scopes: invoiceScopes, required: []string{"customer_id", "items"}, run: createInvoice,
			description: "Create a DRAFT sales invoice (or quotation) with its lines. Nothing is issued until finalize_invoice. " +
				"If a call times out, check list_invoices before calling again.",
			props: object{
				"customer_id": str("from search_contacts"),
				"items": object{"type": "array", "items": object{"type": "object", "properties": itemProps,
					"required": []string{"product_id", "quantity"}}},
				"document_type":      str("TAX_INVOICE (default) or QUOTATION"),
				"company_id":         str("only if there are several companies"),
				"prices_include_tax": boolean("true if unit prices already include tax"),
				"payment_terms_days": str("sets the due date"), "notes": str("printed note"),
				"currency": str("only for a foreign currency"), "exchange_rate": str("company currency per 1 unit of it"),
				"place_of_supply_state_code": str("India only; default from the customer"),
				"customer_country":           str("outside India: ISO code if the customer is abroad"),
				"supply_region":              str("US only, e.g. US-CA"),
			}},
		{name: "add_invoice_line", scopes: invoiceScopes, required: []string{"invoice_id", "product_id", "quantity"}, run: addLine,
			description: "Add a line to a draft.", props: lineProps},
		{name: "remove_invoice_line", scopes: "invoices:write", required: []string{"invoice_id", "line_id"}, run: removeLine,
			description: "Remove a line from a draft.", props: object{"invoice_id": str("draft invoice id"), "line_id": str("line ID from get_invoice")}},
		{name: "finalize_invoice", scopes: "invoices:finalize", required: []string{"invoice_id"}, run: finalizeInvoice,
			description: "Issue a draft: books it, moves stock and fixes tax and total. It cannot be edited afterwards, so get the user's confirmation first.",
			props:       object{"invoice_id": str("draft invoice id")}},
		{name: "record_payment_received", scopes: "payments:write, invoices:read", required: []string{"invoice_id", "amount", "method", "client_ref"}, run: recordReceipt,
			description: "Record money received against a finalized invoice. Confirm the amount with the user first.",
			props: object{"invoice_id": str("finalized invoice id"), "amount": str("amount received"),
				"method": str("CASH, UPI, CARD, BANK_TRANSFER, CHEQUE or OTHER"), "reference": str("bank or UPI reference"),
				"client_ref": str("a new unique id for this payment; send the same one again when retrying, so it is not booked twice")}},
	}
	for i := range tools {
		tools[i].write = true
	}
	return tools
}
