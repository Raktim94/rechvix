import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { QuickAddItemModal, type NewItem } from "../../components/QuickAddItemModal";
import { QuickAddPartyModal } from "../../components/QuickAddPartyModal";
import { SearchIcon } from "../../components/icons";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { GST_STATE_CODES } from "../../lib/gstStateCodes";
import { TaxDetailsFields, type TaxDetails } from "../../components/TaxDetailsFields";
import { EMPTY_TAX_DETAILS, taxDetailsReady } from "../../components/taxDetails";
import { useAuth } from "../../auth/useAuth";
import { useUnsavedWork } from "../../lib/useUnsavedWork";
import { invoiceCurrencyKey, readInvoiceCurrency } from "../../lib/invoicePreferences";
import { LANGUAGES } from "../../i18n";
import { useCurrencies } from "../../lib/reference";
import { formatMoney } from "../../lib/money";
import type { Party } from "../../lib/partyTypes";
import { useOrgContext, companyCurrency } from "../../lib/useOrgContext";
import layout from "../DashboardPage.module.css";
import styles from "./BillingPage.module.css";
import { type DocumentType, type SalesDocument, type SalesDocumentLine } from "./types";

interface BillingLookupResult {
  ProductID: string;
  ProductName: string;
  HSNSACCode: string;
  ProductVariantID: string;
  SKUCode: string;
  QuantityOnHand: string;
  QuantityAvailable: string;
  UnitPrice: { amount: string; currency: string } | null;
}

interface AgeingBucket {
  Total: { amount: string; currency: string };
}

interface TaxRegistration {
  StateCode: string;
  IsPrimary: boolean;
}

/** One cart line's quantity, editable in place — committed on blur or
 * Enter, reverted on Escape. Local, uncontrolled-feeling state so
 * typing "5" doesn't fight the server round-trip on every keystroke;
 * the line's real quantity (from the server) is what it resets to
 * whenever the row itself changes underneath it. */
function EditableQty({ line, onCommit, disabled }: { line: SalesDocumentLine; onCommit: (quantity: string) => void; disabled: boolean }) {
  const [value, setValue] = useState(line.Quantity);
  useEffect(() => setValue(line.Quantity), [line.Quantity, line.ID]);

  function commit() {
    const trimmed = value.trim();
    if (trimmed && trimmed !== line.Quantity && Number(trimmed) > 0) {
      onCommit(trimmed);
    } else {
      setValue(line.Quantity); // invalid/unchanged — snap back rather than leaving a bad value showing
    }
  }

  return (
    <input
      className={ui.input}
      style={{ width: 70, textAlign: "right" }}
      inputMode="decimal"
      value={value}
      disabled={disabled}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setValue(line.Quantity);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** Same commit-on-blur/Enter, revert-on-Escape shape as EditableQty above,
 * for the one other per-line field the API already accepts on the same PUT
 * (line_discount_amount) but the table never exposed a way to actually
 * edit — a discount used to mean deleting the line and re-adding it at a
 * lower price, which just corrupts the "what was this item's real price"
 * record instead of recording an actual discount. Blank reads as "0", not
 * "unset" — there's no separate not-discounted state to preserve. */
function EditableDiscount({ line, onCommit, disabled }: { line: SalesDocumentLine; onCommit: (discount: string) => void; disabled: boolean }) {
  const [value, setValue] = useState(line.LineDiscountAmount.amount);
  useEffect(() => setValue(line.LineDiscountAmount.amount), [line.LineDiscountAmount.amount, line.ID]);

  function commit() {
    const trimmed = value.trim();
    const normalized = trimmed === "" ? "0" : trimmed;
    if (normalized !== line.LineDiscountAmount.amount && Number(normalized) >= 0) {
      onCommit(normalized);
    } else {
      setValue(line.LineDiscountAmount.amount);
    }
  }

  return (
    <input
      className={ui.input}
      style={{ width: 84, textAlign: "right" }}
      inputMode="decimal"
      placeholder="0"
      value={value === "0" ? "" : value}
      disabled={disabled}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setValue(line.LineDiscountAmount.amount);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** Mirrors gstindia.httpapi's tax-rate list shape (same one GstPage's own
 * TaxRatesSection already trusts) — only the fields this per-line display
 * needs. */
interface HSNTaxRate {
  GSTRate: string;
}

/** A line's applicable GST% during billing — until now, nothing on this
 * screen showed what tax rate would apply; a line's real tax only became
 * visible after finalize, on the printed invoice. Looks the HSN/SAC code
 * up against GET /gst/tax-rates/{hsn} (the same admin-configured
 * tax_rate_master rows FinalizeDocument's real TaxEngine reads from,
 * already ordered newest-ValidFrom-first server-side — same "just take
 * the first row" simplicity GstPage's own TaxRatesSection already uses,
 * not stricter). Purely informational: FinalizeDocument's own
 * server-side calculation remains the actual source of truth for what
 * gets charged. */
function LineGstRate({ hsnSacCode }: { hsnSacCode: string }) {
  const trimmed = hsnSacCode.trim();
  const rates = useQuery({
    queryKey: ["gst-rate-for-hsn", trimmed],
    queryFn: () => api.getListField<HSNTaxRate>(`/gst/tax-rates/${encodeURIComponent(trimmed)}`, "tax_rates"),
    enabled: trimmed.length > 0,
    staleTime: 60_000,
  });
  if (!trimmed) return <span className={ui.muted}>—</span>;
  if (rates.isPending) return <span className={ui.muted}>…</span>;
  const current = rates.data?.[0];
  return current ? <span>{current.GSTRate}%</span> : <span className={ui.muted}>—</span>;
}

/** The billing counter — brief's "exceptional attention" screen. A sale is
 * a real DRAFT sales_documents row from the moment the customer is picked
 * (not client-side-only state until some later "save"): every add-line
 * call is a real, immediately-persisted API call. That is what makes
 * "hold" free — navigating away just leaves a DRAFT sitting in the Sales
 * list, and "restore" is just opening that same document again
 * (SalesDetailPage's "Continue billing" button routes back here with the
 * existing id).
 */
export function BillingPage({ resumeDocumentId, initialCustomerId, initialDocumentType }: { resumeDocumentId?: string; initialCustomerId?: string; initialDocumentType?: "QUOTATION" }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const org = useOrgContext();
  const supplierCountry = org.legalEntity?.CountryCode ?? "IN";
  const isIndia = supplierCountry === "IN";
  const currencies = useCurrencies();
  const baseCurrency = companyCurrency(org);
  const [chosenCurrency, setChosenCurrency] = useState("");
  const { session } = useAuth();
  const preferenceKey = invoiceCurrencyKey(session?.organisationId ?? "", session?.userId ?? "", org.legalEntity?.ID ?? "");
  const invoiceCurrency = chosenCurrency || readInvoiceCurrency(preferenceKey, baseCurrency);
  const [invoiceLanguage, setInvoiceLanguage] = useState("");
  const [termsDays, setTermsDays] = useState("0");
  const [saleNotes, setSaleNotes] = useState("");
  const [saleTerms, setSaleTerms] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const foreignCurrency = invoiceCurrency !== baseCurrency;
  const validRate = !foreignCurrency || (/^\d+(\.\d{1,12})?$/.test(exchangeRate) && Number(exchangeRate) > 0);


  const [documentId, setDocumentId] = useState<string | undefined>(resumeDocumentId);
  const [documentType, setDocumentType] = useState<DocumentType>(resumeDocumentId ? "TAX_INVOICE" : initialDocumentType ?? "TAX_INVOICE");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customer, setCustomer] = useState<Party | null>(null);
  const [showCustomerResults, setShowCustomerResults] = useState(false);
  // null = "use the derived default" (customer's own registered GST
  // state, falling back to the seller's own state for an unregistered/
  // walk-in customer) — a cashier can still override it before Start
  // Sale, but the default is no longer just "always the seller's state"
  // (see placeOfSupplyDefault below for why that was a real bug: it
  // silently forced CGST+SGST on every single inter-state sale,
  // gstindia.Engine's intra/inter-state split is purely
  // SupplierStateCode == SupplyPlace.StateCode).
  const [placeOfSupplyOverride, setPlaceOfSupplyOverride] = useState<string | null>(null);
  // Outside India there is no GST place of supply; these facts drive the VAT/sales-tax engine instead.
  const [taxDetails, setTaxDetails] = useState<TaxDetails>(EMPTY_TAX_DETAILS);

  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [chargePreset, setChargePreset] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [productResults, setProductResults] = useState<BillingLookupResult[]>([]);
  // A sales line carries only its ProductVariantID — there's no
  // variant-by-id lookup endpoint, so the cart could only ever show each
  // line's HSN/SAC code, i.e. a cashier mid-sale sees "84193200" where
  // the customer sees "Paper Bundle". Every item added here came from a
  // search result that DID carry the name, so remember it as we go.
  // Lines restored from a held draft (added in an earlier session) fall
  // back to the HSN code, same as before.
  const [nameByVariant, setNameByVariant] = useState<Record<string, string>>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customerSearchRef = useRef<HTMLInputElement>(null);

  // There's only ever one price list per organisation now (Pricing page
  // removed — price lives directly on the product, brief simplification).
  // ensure-default is idempotent: it creates the org's "Default" list on
  // first call and just returns it on every call after, so this is safe
  // to call from every billing session with no separate setup step.
  const defaultPriceList = useQuery({
    queryKey: ["default-price-list", org.organisation?.DefaultCurrencyCode],
    queryFn: () => api.post<{ ID: string }>("/pricing/price-lists/ensure-default", { currency_code: companyCurrency(org) }),
    enabled: !!org.organisation,
  });
  const priceListId = defaultPriceList.data?.ID ?? "";

  useEffect(() => {
    if (!showCustomerResults) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowCustomerResults(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [showCustomerResults]);

  const doc = useQuery({
    queryKey: ["sales-document", documentId],
    queryFn: () => api.get<{ document: SalesDocument; lines: SalesDocumentLine[]; line_names?: Record<string, string> }>(`/sales/documents/${documentId}`),
    enabled: !!documentId,
  });

  // Resuming a held draft: hydrate the customer field from the loaded
  // document once, so the header reads correctly without a second lookup
  // UI — the customer picker above is naturally disabled once a document
  // exists (see below). Fetches the real party record (not just its ID)
  // so the header shows the customer's name, not a raw UUID.
  useEffect(() => {
    if (!resumeDocumentId || !doc.data || customer) return;
    const partyId = doc.data.document.CustomerPartyID;
    api
      .get<Party>(`/contacts/parties/${partyId}`)
      .then(setCustomer)
      .catch(() => setCustomer({ ID: partyId } as Party));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.data]);

  const launchCustomer = useQuery({
    queryKey: ["crm-launch-customer", initialCustomerId],
    queryFn: () => api.get<Party>(`/contacts/parties/${initialCustomerId}`),
    enabled: !!initialCustomerId && !resumeDocumentId,
    retry: false,
  });
  const appliedLaunch = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!launchCustomer.data || resumeDocumentId || appliedLaunch.current === initialCustomerId) return;
    appliedLaunch.current = initialCustomerId;
    setCustomer(launchCustomer.data);
  }, [launchCustomer.data, initialCustomerId, resumeDocumentId]);

  const customerSearch = useQuery({
    queryKey: ["party-search", customerQuery],
    queryFn: () => api.getListField<Party>(`/contacts/parties?q=${encodeURIComponent(customerQuery)}`, "parties"),
    enabled: customerQuery.length >= 2 && !documentId,
  });

  const customerAgeing = useQuery({
    queryKey: ["party-ageing", customer?.ID],
    queryFn: () => api.get<AgeingBucket>(`/accounting/parties/${customer?.ID}/ageing`),
    enabled: !!customer && customer.ID !== resumeDocumentId,
  });

  // Place of supply drives CGST+SGST vs. IGST (gstindia.Engine: purely
  // SupplierStateCode == SupplyPlace.StateCode) and is immutable once a
  // document is created (sales/app.CreateDocumentParams's own doc
  // comment) — it has to be right *before* Start Sale, not fixable after.
  // Defaults to the customer's own registered GST state (their primary
  // registration if they have more than one) rather than blindly the
  // seller's own state, which used to silently force every single
  // inter-state sale to intra-state tax treatment.
  const customerTaxRegistrations = useQuery({
    queryKey: ["party-tax-registrations", customer?.ID],
    queryFn: () => api.getListField<TaxRegistration>(`/contacts/parties/${customer?.ID}/tax-registrations`, "tax_registrations"),
    enabled: !!customer && !documentId,
  });
  const placeOfSupplyDefault =
    customerTaxRegistrations.data?.find((r) => r.IsPrimary)?.StateCode ||
    customerTaxRegistrations.data?.[0]?.StateCode ||
    org.legalEntity?.GSTStateCode ||
    "";
  const placeOfSupply = placeOfSupplyOverride ?? placeOfSupplyDefault;

  // Shared by the debounced-as-you-type search below AND the barcode-
  // scan Enter handler, which can't just read productResults state — a
  // scanner types its whole code and sends Enter fast enough that the
  // 150ms debounce below often hasn't resolved yet, so Enter needs its
  // own immediate, undebounced fetch rather than trusting whatever's
  // currently in state.
  async function fetchProductResults(query: string): Promise<BillingLookupResult[]> {
    const params = new URLSearchParams({ q: query });
    if (org.warehouse) params.set("warehouse_id", org.warehouse.ID);
    if (priceListId) params.set("price_list_id", priceListId);
    if (documentId) params.set("document_id", documentId);
    const res = await api.get<{ results: BillingLookupResult[] | null }>(`/sales/billing-lookup?${params.toString()}`);
    return res.results ?? [];
  }

  // No minimum query length: an empty productQuery still runs this (as
  // "" against the backend, which browses the whole active catalogue —
  // see SearchByName) so the panel below is a scrollable browse list from
  // the moment a sale starts, not just a search box. A shop with a few
  // hundred products can't rely on staff remembering exact names.
  useEffect(() => {
    if (!documentId) {
      setProductResults([]);
      return;
    }
    const handle = setTimeout(() => {
      fetchProductResults(productQuery)
        .then(setProductResults)
        .catch(() => setProductResults([]));
    }, 150);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productQuery, documentId, org.warehouse, priceListId]);

  const startSale = useMutation({
    mutationFn: async () => {
      if (!customer || !org.legalEntity || !org.branch || !org.warehouse || !org.organisation) {
        throw new Error(t("billing.missingOrg"));
      }
      return api.post<SalesDocument>("/sales/documents", {
        legal_entity_id: org.legalEntity.ID,
        branch_id: org.branch.ID,
        warehouse_id: org.warehouse.ID,
        customer_party_id: customer.ID,
        document_type: documentType,
        ...(isIndia
          ? { place_of_supply_state_code: placeOfSupply || org.legalEntity.GSTStateCode || "00" }
          : {
              customer_country: taxDetails.customerCountry || undefined,
              supply_region: taxDetails.supplyRegion || undefined,
              customer_tax_exempt: taxDetails.taxExempt,
              equivalence_surcharge: taxDetails.surcharge,
              customer_tax_registration_id: taxDetails.registrationId || undefined,
            }),
        currency_code: invoiceCurrency,
        base_currency_code: baseCurrency,
        exchange_rate: foreignCurrency ? exchangeRate : "1",
        invoice_language: invoiceLanguage || org.legalEntity.InvoiceLanguage || "",

        pricing_mode: taxDetails.pricesIncludeTax ? "INCLUSIVE" : "EXCLUSIVE",
        ...(Number(termsDays) > 0 ? { payment_terms_days: Number(termsDays), due_date: dueDateFor(Number(termsDays)) } : {}),
        ...(saleNotes.trim() ? { notes: saleNotes.trim() } : {}),
        ...(saleTerms.trim() ? { terms_and_conditions: saleTerms.trim() } : {}),
      });
    },
    onSuccess: (d) => {
      setDocumentId(d.ID);
      setTimeout(() => searchInputRef.current?.focus(), 0);
    },
  });

  const addLine = useMutation({
    mutationFn: async (vars: { productVariantId: string; unitId: string; quantity: string; unitPrice: string }) =>
      api.post(`/sales/documents/${documentId}/lines`, {
        product_variant_id: vars.productVariantId,
        unit_id: vars.unitId,
        quantity: vars.quantity,
        unit_price: vars.unitPrice,
        line_discount_amount: "0",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-document", documentId] });
      setProductQuery("");
      setProductResults([]);
      searchInputRef.current?.focus();
    },
  });

  // Fixing a quantity or discount, or removing an item scanned by mistake,
  // used to mean abandoning the whole draft and starting over — there was
  // no line-update/delete endpoint at all. Both now exist; whichever of
  // quantity/discount isn't being changed is resent as-is so the other
  // never silently resets.
  const updateLine = useMutation({
    mutationFn: async (vars: { line: SalesDocumentLine; quantity?: string; discount?: string }) =>
      api.put(`/sales/documents/${documentId}/lines/${vars.line.ID}`, {
        quantity: vars.quantity ?? vars.line.Quantity,
        unit_price: vars.line.UnitPrice.amount,
        line_discount_amount: vars.discount ?? vars.line.LineDiscountAmount.amount,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["sales-document", documentId] }),
  });

  const removeLine = useMutation({
    mutationFn: (lineId: string) => api.delete(`/sales/documents/${documentId}/lines/${lineId}`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["sales-document", documentId] }),
  });

  // The org's own generic customer for a walk-in/cash sale that doesn't
  // warrant looking up or creating a real contact — reuses one shared
  // "Walk-in Customer" party across every such sale (found by exact
  // name, created once on first use) rather than the counter needing a
  // real customer picked for every single quick sale.
  const startWalkIn = useMutation({
    mutationFn: async () => {
      const matches = await api.getListField<Party>(`/contacts/parties?q=${encodeURIComponent("Walk-in Customer")}`, "parties");
      const existing = matches.find((p) => p.LegalName.toLowerCase() === "walk-in customer");
      if (existing) return existing;
      return api.post<Party>("/contacts/parties", {
        party_type: "CUSTOMER",
        legal_name: "Walk-in Customer",
        currency_code: companyCurrency(org),
      });
    },
    onSuccess: (party) => {
      setCustomer(party);
      setPlaceOfSupplyOverride(null);
      setCustomerQuery("");
      setShowCustomerResults(false);
    },
  });

  // Lines are already on the server once a sale has started; this also keeps
  // the choices made before that, and remembers which sale was on screen.
  const unsaved = useUnsavedWork({
    kind: "sale",
    keepOnExit: !documentId,
    dirty: !!documentId || !!customer || !!saleNotes.trim(),
    label: customer?.LegalName ?? "",
    data: { documentId, documentType, customer, termsDays, saleNotes, saleTerms, placeOfSupplyOverride, chosenCurrency, invoiceLanguage, exchangeRate, taxDetails },
    restore: (d) => {
      setDocumentId(d.documentId);
      setDocumentType(d.documentType);
      setCustomer(d.customer);
      setTermsDays(d.termsDays);
      setSaleNotes(d.saleNotes);
      setSaleTerms(d.saleTerms);
      setPlaceOfSupplyOverride(d.placeOfSupplyOverride);
      setChosenCurrency(d.chosenCurrency);
      setInvoiceLanguage(d.invoiceLanguage);
      setExchangeRate(d.exchangeRate);
      setTaxDetails(d.taxDetails);
    },
  });
  // The power can go after finalizing reached the server but before the screen moved on.
  const status = doc.data?.document.Status;
  useEffect(() => {
    if (!documentId || !status || status === "DRAFT") return;
    unsaved.done();
    void navigate({ to: "/sales/$id", params: { id: documentId } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, status]);

  const finalize = useMutation({
    mutationFn: () => api.post<SalesDocument>(`/sales/documents/${documentId}/finalize`),
    onSuccess: (d) => {
      unsaved.done();
      void navigate({ to: "/sales/$id", params: { id: d.ID } });
    },
  });

  async function handleAddProduct(result: BillingLookupResult) {
    // Adding the same product a second time (a repeat "Add" click, or the
    // same barcode scanned twice) used to always POST a brand-new line —
    // two separate rows both reading quantity 1, instead of one row at
    // quantity 2. Merge into the existing line instead, same as any real
    // billing counter would.
    const existing = lines.find((l) => l.ProductVariantID === result.ProductVariantID);
    if (existing) {
      updateLine.mutate({ line: existing, quantity: String(Number(existing.Quantity) + 1) });
      setProductQuery("");
      setProductResults([]);
      searchInputRef.current?.focus();
      return;
    }
    let unitId: string;
    try {
      const product = await api.get<{ ID: string; BaseUOMID: string }>(`/catalogue/products/${result.ProductID}`);
      unitId = product.BaseUOMID;
    } catch {
      return;
    }
    setNameByVariant((cur) => ({ ...cur, [result.ProductVariantID]: result.ProductName }));
    addLine.mutate({
      productVariantId: result.ProductVariantID,
      unitId,
      quantity: "1",
      unitPrice: result.UnitPrice?.amount ?? "0",
    });
  }

  // A just-created item goes straight onto the bill at its sale rate.
  function addNewItem(item: NewItem) {
    setNameByVariant((cur) => ({ ...cur, [item.variantId]: item.name }));
    addLine.mutate({ productVariantId: item.variantId, unitId: item.unitId, quantity: "1", unitPrice: item.salePrice || "0" });
    setProductQuery("");
    searchInputRef.current?.focus();
  }

  // A barcode scanner types the whole code then sends Enter itself —
  // waiting for the debounced dropdown and a manual "Add" click on
  // every single scan is exactly the friction a scanner is supposed to
  // remove. Enter re-fetches immediately (not trusting productResults,
  // which the 150ms debounce above may not have resolved yet) and adds
  // straight away when there's exactly one match — an ambiguous name
  // search with several results still falls through to the normal
  // dropdown-and-click flow rather than guessing which one was meant.
  const [scanning, setScanning] = useState(false);
  async function handleSearchEnter() {
    const query = productQuery.trim();
    if (query.length < 2 || scanning) return;
    setScanning(true);
    try {
      const results = await fetchProductResults(query);
      setProductResults(results);
      if (results.length === 1 && results[0]) {
        await handleAddProduct(results[0]);
      } else if (results.length === 0) {
        // Nothing matches what was typed or scanned: offer to create it
        // right here instead of leaving the cashier at a dead end.
        setNewItemOpen(true);
      }
    } catch {
      // Leave whatever's already shown — same "don't blank the screen
      // on a transient failure" as the debounced search's own catch.
    } finally {
      setScanning(false);
    }
  }

  const lines = doc.data?.lines ?? [];
  const grandTotal = doc.data?.document.GrandTotalAmount;
  // GrandTotalAmount is only ever computed at finalize (tax calculation
  // happens then, not per-line) — a DRAFT document's own total is
  // always null. Without this, the counter showed nothing at all for
  // "how much does this add up to so far" while still adding items,
  // which is the one number a cashier and a customer both actually
  // want to see mid-sale. Sum of line totals only (pre-tax) — never
  // presented as the final amount, which is what "Grand total" alone
  // (once it exists, post-finalize) still means.
  const runningSubtotal = lines.reduce((sum, l) => sum + Number(l.LineTotal.amount), 0);
  const currencyCode = grandTotal?.currency ?? doc.data?.document.CurrencyCode ?? org.legalEntity?.BaseCurrencyCode ?? companyCurrency(org);

  // Counter shortcuts (brief §18): F2 product search, F3 customer search,
  // Ctrl+Enter finalize — the three real actions this screen actually
  // has, rather than mapping the brief's full F1-F9 list onto controls
  // that don't exist here. Each ref-focus is a safe no-op when that
  // field isn't currently mounted (e.g. F2 before a document/customer
  // exists yet), so no extra guard condition is needed beyond that.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "F3") {
        e.preventDefault();
        customerSearchRef.current?.focus();
      } else if (e.ctrlKey && e.key === "Enter") {
        e.preventDefault();
        if (lines.length > 0 && !finalize.isPending) finalize.mutate();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [lines.length, finalize]);

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{resumeDocumentId ? t("billing.titleContinue") : t("billing.titleNew")}</h1>
          <p className={layout.subtitle}>{t("billing.subtitle")}</p>
          <p className={`${ui.muted} ${styles.kbdHint}`} style={{ marginTop: 2 }}>
            <kbd>F2</kbd> {t("billing.hintSearchProduct")} · <kbd>F3</kbd> {t("billing.hintSearchCustomer")} · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> {t("billing.hintFinalize")}
          </p>
        </div>
      </div>

      <div className={layout.panel}>
        <div className={styles.headerGrid}>
          <div className={ui.field}>
            <label htmlFor="doc-type">{t("billing.documentType")}</label>
            <select
              id="doc-type"
              className={ui.select}
              value={documentType}
              disabled={!!documentId}
              onChange={(e) => setDocumentType(e.target.value as DocumentType)}
            >
              {(["TAX_INVOICE", "POS_INVOICE", "QUOTATION", "SALES_ORDER"] as DocumentType[]).map((dt) => (
                <option key={dt} value={dt}>
                  {t(`salesList.type.${dt}`)}
                </option>
              ))}
            </select>
          </div>

          <div className={`${ui.field} ${styles.customerField}`}>
            <label htmlFor="customer-search">{t("billing.customer")}</label>
            {customer && documentId ? (
              <div className={styles.customerBadge}>
                <strong>{customer.LegalName || customer.ID}</strong>
              </div>
            ) : customer ? (
              <div className={styles.customerBadge}>
                <strong>{customer.LegalName}</strong>
                {customerAgeing.data ? (
                  <span className={styles.customerBalance}>
                    {t("billing.outstanding", { amount: formatMoney(customerAgeing.data.Total) })}
                    {customer.CreditLimitAmount ? ` · ${t("billing.creditLimit", { amount: formatMoney({ amount: customer.CreditLimitAmount, currency: companyCurrency(org) }) })}` : ""}
                  </span>
                ) : null}
                <button
                  type="button"
                  className={ui.btnSecondary}
                  onClick={() => {
                    setCustomer(null);
                    setPlaceOfSupplyOverride(null);
                  }}
                >
                  {t("billing.change")}
                </button>
              </div>
            ) : (
              <div className={styles.customerSearchRow}>
                <div className={styles.customerSearchWrap}>
                  {launchCustomer.isError ? <p role="alert">{t("billing.crmLoadFailed")} <button type="button" onClick={() => void launchCustomer.refetch()}>{t("billing.retryInline")}</button>.</p> : null}
                  <input
                    id="customer-search"
                    ref={customerSearchRef}
                    className={ui.input}
                    placeholder={t("billing.customerPlaceholder")}
                    value={customerQuery}
                    onChange={(e) => {
                      setCustomerQuery(e.target.value);
                      setShowCustomerResults(true);
                    }}
                    onFocus={() => setShowCustomerResults(true)}
                    autoComplete="off"
                  />
                  {showCustomerResults && customerQuery.trim().length >= 2 ? (
                    <ul className={styles.dropdown} role="menu" aria-label={t("billing.customerResults")}>
                      {customerSearch.data && customerSearch.data.length > 0 ? (
                        customerSearch.data.map((p) => (
                          <li key={p.ID}>
                            <button
                              type="button"
                              role="menuitem"
                              className={styles.dropdownItem}
                              onClick={() => {
                                setCustomer(p);
                                setPlaceOfSupplyOverride(null);
                                setShowCustomerResults(false);
                              }}
                            >
                              {p.LegalName} {p.Phone ? <span className={ui.muted}>· {p.Phone}</span> : null}
                            </button>
                          </li>
                        ))
                      ) : (
                        <li className={ui.muted} style={{ padding: "8px 12px" }}>
                          {t("billing.noMatch", { query: customerQuery })}
                        </li>
                      )}
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          className={styles.dropdownItem}
                          onClick={() => {
                            setShowCustomerResults(false);
                            setQuickAddOpen(true);
                          }}
                        >
                          <strong style={{ color: "var(--color-accent)" }}>{customerQuery.trim() ? t("billing.newCustomerNamed", { name: customerQuery.trim() }) : t("billing.newCustomer")}</strong>
                        </button>
                      </li>
                    </ul>
                  ) : null}
                </div>
                <button type="button" className={ui.btnSecondary} onClick={() => setQuickAddOpen(true)}>
                  {t("billing.newShort")}
                </button>
                <button type="button" className={ui.btnSecondary} disabled={startWalkIn.isPending} onClick={() => startWalkIn.mutate()} title={t("billing.walkInTitle")}>
                  {startWalkIn.isPending ? "…" : t("billing.walkIn")}
                </button>
              </div>
            )}
          </div>

          {customer && !documentId && !isIndia ? (
            <TaxDetailsFields supplierCountry={supplierCountry} customerId={customer.ID} value={taxDetails} onChange={setTaxDetails} />
          ) : null}

          {customer && !documentId && isIndia ? (
            <div className={ui.field}>
              <label htmlFor="place-of-supply">{t("billing.placeOfSupply")}</label>
              <select
                id="place-of-supply"
                className={ui.select}
                value={placeOfSupply}
                onChange={(e) => setPlaceOfSupplyOverride(e.target.value)}
              >
                <option value="" disabled>
                  {t("billing.selectState")}
                </option>
                {GST_STATE_CODES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
              <p className={ui.muted} style={{ marginTop: 4 }}>
                {t("billing.posHelp")}
              </p>
              <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={taxDetails.pricesIncludeTax}
                  onChange={(e) => setTaxDetails({ ...taxDetails, pricesIncludeTax: e.target.checked })}
                />
                {t("billing.pricesIncludeGst")}
              </label>
              {!placeOfSupply ? (
                <p className={ui.muted} style={{ marginTop: 4 }} role="status">
                  {t("billing.chooseState")}{" "}
                  {org.legalEntity?.GSTStateCode ? null : (
                    <>
                      {t("billing.setStatePrefix")} <Link to="/settings">{t("billing.settings")}</Link> {t("billing.setStateSuffix")}
                    </>
                  )}
                </p>
              ) : null}
            </div>
          ) : null}

          <details className={styles.moreOptions} style={{ gridColumn: "1 / -1" }} open={!documentId && foreignCurrency ? true : undefined}>
            <summary>
              {t("billing.moreOptions", { language: doc.data?.document.InvoiceLanguage || invoiceLanguage || t("billing.companyDefault").toLowerCase(), currency: doc.data?.document.CurrencyCode ?? invoiceCurrency })}
            </summary>
            <div className={styles.moreOptionsBody}>
          <div className={ui.field}>
            <label htmlFor="invoice-language">{t("billing.invoiceLanguage")}</label>
            <select id="invoice-language" className={ui.select} disabled={!!documentId} value={doc.data?.document.InvoiceLanguage ?? invoiceLanguage} onChange={e => setInvoiceLanguage(e.target.value)}>
              <option value="">{t("billing.companyDefault")}</option>
              {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="invoice-currency">{t("billing.invoiceCurrency")}</label>
            <select id="invoice-currency" className={ui.select} disabled={!!documentId || currencies.isPending || currencies.isError} value={doc.data?.document.CurrencyCode ?? invoiceCurrency} onChange={e => { setChosenCurrency(e.target.value); setExchangeRate(""); }}>
              <option value={baseCurrency}>{t("billing.bookCurrency", { code: baseCurrency })}</option>
              {(currencies.data ?? []).filter(c => c.code !== baseCurrency).map(c => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
            </select>
            {currencies.isError ? <p role="alert">{t("billing.currenciesFailed")} <button type="button" onClick={() => void currencies.refetch()}>{t("billing.retry")}</button></p> : null}
          </div>
          <div className={ui.field}>
            <label htmlFor="payment-terms">{t("billing.paymentTerms")}</label>
            <select id="payment-terms" className={ui.select} disabled={!!documentId} value={doc.data?.document.PaymentTermsDays?.toString() ?? termsDays} onChange={e => setTermsDays(e.target.value)}>
              {[0, 7, 15, 30, 45, 60].map(d => <option key={d} value={d}>{d === 0 ? t("billing.dueOnReceipt") : t("billing.netDays", { days: d })}</option>)}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="sale-notes">{t("billing.notes")}</label>
            <textarea id="sale-notes" className={ui.input} rows={2} maxLength={1000} disabled={!!documentId} value={doc.data?.document.Notes ?? saleNotes} onChange={e => setSaleNotes(e.target.value)} />
          </div>
          <div className={ui.field}>
            <label htmlFor="sale-terms">{t("billing.termsAndConditions")}</label>
            <textarea id="sale-terms" className={ui.input} rows={3} maxLength={2000} disabled={!!documentId} value={doc.data?.document.TermsAndConditions ?? saleTerms} onChange={e => setSaleTerms(e.target.value)} />
          </div>
          {(doc.data?.document.CurrencyCode ? doc.data.document.CurrencyCode !== baseCurrency : foreignCurrency) ? <div className={ui.field}>
            <label htmlFor="invoice-rate">{t("billing.exchangeRate", { base: baseCurrency, currency: doc.data?.document.CurrencyCode ?? invoiceCurrency })}</label>
            <input id="invoice-rate" className={ui.input} inputMode="decimal" value={doc.data?.document.ExchangeRate ?? exchangeRate} disabled={!!documentId} onChange={e => setExchangeRate(e.target.value)} aria-describedby="invoice-rate-help" />
            <p id="invoice-rate-help" className={ui.muted}>{t("billing.exchangeRateHelp", { base: baseCurrency })}</p>
          </div> : null}
            </div>
          </details>

          {!documentId ? (
            <button
              type="button"
              className={ui.btnPrimary}
              disabled={!validRate || !customer || (isIndia ? !placeOfSupply : !taxDetailsReady(supplierCountry, taxDetails)) || org.isPending || startSale.isPending}
              onClick={() => startSale.mutate()}
            >
              {startSale.isPending ? t("billing.starting") : t("billing.startSale")}
            </button>
          ) : null}
          {!documentId && !customer ? (
            <p className={ui.muted} style={{ gridColumn: "1 / -1", margin: 0 }}>
              {t("billing.pickCustomerHint")}
            </p>
          ) : null}
        </div>
        {startSale.isError ? (
          <p className={styles.errorText} role="alert">
            {startSale.error instanceof ApiError ? startSale.error.message : t("billing.startFailed")}
          </p>
        ) : null}
        {startWalkIn.isError ? (
          <p className={styles.errorText} role="alert">
            {startWalkIn.error instanceof ApiError ? startWalkIn.error.message : t("billing.walkInFailed")}
          </p>
        ) : null}
        {org.isError ? (
          <p className={styles.errorText} role="alert">
            {t("billing.orgLoadFailed")}
          </p>
        ) : null}
      </div>

      {/* The item search and the cart render from the moment this screen
          opens, not only once a customer has been picked and "Start sale"
          clicked — the shape of the bill you're about to write should be
          visible immediately (and it's most of what made this screen read
          as an empty page before). Both are inert until a draft exists;
          the search input says so rather than silently doing nothing. */}
      <>
          <div className={layout.panel} data-inert={!documentId ? "true" : undefined}>
            <label htmlFor="product-search" className={styles.searchLabel}>
              {t("billing.searchLabel")}
            </label>
            <div className={styles.searchInputWrap}>
              <SearchIcon className={styles.searchInputIcon} aria-hidden="true" />
              <input
                id="product-search"
                ref={searchInputRef}
                className={`${ui.input} ${styles.searchInput}`}
                placeholder={documentId ? t("billing.searchPlaceholderOn") : customer ? t("billing.searchPlaceholderStart") : t("billing.searchPlaceholderOff")}
                value={productQuery}
                disabled={!documentId}
                onChange={(e) => setProductQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSearchEnter();
                  }
                }}
                autoComplete="off"
              />
              <button type="button" className={ui.btnSecondary} disabled={!documentId} onClick={() => { setChargePreset(""); setNewItemOpen(true); }}>
                {t("billing.addNewItem")}
              </button>
              <button type="button" className={ui.btnSecondary} disabled={!documentId} onClick={() => { setChargePreset(t("billing.shipping")); setNewItemOpen(true); }}>
                {t("billing.addShipping")}
              </button>
              <button type="button" className={ui.btnSecondary} disabled={!documentId} onClick={() => { setChargePreset(t("billing.installation")); setNewItemOpen(true); }}>
                {t("billing.addInstallation")}
              </button>
            </div>
            {/* Browsing the whole catalogue helps on an empty sale; once items are
                on the bill it only pushes them off screen, so then results show
                only while the operator is searching. */}
            {productResults.length > 0 && (productQuery.trim().length > 0 || lines.length === 0) ? (
              <div className={styles.resultsTable}>
                <div className={styles.resultsHeader}>
                  <span>{t("billing.results.item")}</span>
                  <span className={styles.resultsHeaderNum}>{t("billing.results.stock")}</span>
                  <span className={styles.resultsHeaderNum}>{t("billing.results.price")}</span>
                  <span />
                </div>
                <div className={styles.resultsBody}>
                  {productResults.map((r) => {
                    const stock = Number(r.QuantityAvailable || "0");
                    return (
                      <div key={r.ProductVariantID} className={styles.resultRow}>
                        <div className={styles.resultName}>
                          <strong>{r.ProductName}</strong>
                          <span className={ui.muted}>{t("billing.results.sku", { sku: r.SKUCode || "—" })}</span>
                        </div>
                        {stock >= 5 ? (
                          <span className={ui.muted}>{t("billing.results.inStock", { qty: r.QuantityAvailable })}</span>
                        ) : (
                          <span className={ui.badge} data-tone={stock <= 0 ? "negative" : "warning"}>
                            {stock <= 0 ? t("billing.results.outOfStock") : t("billing.results.onlyLeft", { qty: r.QuantityAvailable })}
                          </span>
                        )}
                        <span className={styles.resultPrice}>{r.UnitPrice ? formatMoney(r.UnitPrice) : "—"}</span>
                        <button type="button" className={ui.btnPrimary} disabled={addLine.isPending} onClick={() => handleAddProduct(r)}>
                          {t("billing.results.add")}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <div className={layout.panel}>
            <h2>{t("billing.items", { count: lines.length })}</h2>
            {lines.length === 0 ? (
              <div className={ui.tableScroll} tabIndex={0}>
                <table className={`${ui.table} ${styles.lineGrid}`}>
                  <thead>
                    <tr>
                      <th scope="col" className={styles.colNum}>
                        #
                      </th>
                      <th scope="col">{t("billing.col.item")}</th>
                      <th scope="col">{isIndia ? "HSN/SAC" : t("billing.col.taxCategory")}</th>
                      {isIndia ? (
                        <th scope="col" className={styles.colRight}>
                          {t("billing.col.gst")}
                        </th>
                      ) : null}
                      <th scope="col" className={styles.colRight}>
                        {t("billing.col.qty")}
                      </th>
                      <th scope="col" className={styles.colRight}>
                        {t("billing.col.rate")}
                      </th>
                      <th scope="col" className={styles.colRight}>
                        {t("billing.col.discount")}
                      </th>
                      <th scope="col" className={styles.colRight}>
                        {t("billing.col.amount")}
                      </th>
                      <th scope="col"><span className="srOnly">{t("billing.col.actions")}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td colSpan={isIndia ? 9 : 8} className={styles.gridEmpty}>
                        {documentId ? t("billing.emptyStarted") : t("billing.emptyNotStarted")}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={ui.tableScroll} tabIndex={0}>
                <table className={`${ui.table} ${styles.lineGrid}`}>
                  <thead>
                    <tr>
                      <th scope="col" className={`${styles.colNum} ${styles.hideSm}`}>
                        #
                      </th>
                      <th scope="col">{t("billing.col.item")}</th>
                      <th scope="col" className={styles.hideSm}>{isIndia ? "HSN/SAC" : t("billing.col.taxCategory")}</th>
                      {isIndia ? (
                        <th scope="col" className={`${styles.colRight} ${styles.hideSm}`}>
                          {t("billing.col.gst")}
                        </th>
                      ) : null}
                      <th scope="col" className={styles.colRight}>
                        {t("billing.col.qty")}
                      </th>
                      <th scope="col" className={`${styles.colRight} ${styles.hideSm}`}>
                        {t("billing.col.rate")}
                      </th>
                      <th scope="col" className={`${styles.colRight} ${styles.hideSm}`}>
                        {t("billing.col.discount")}
                      </th>
                      <th scope="col" className={styles.colRight}>
                        {t("billing.col.amount")}
                      </th>
                      <th scope="col"><span className="srOnly">{t("billing.col.actions")}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.ID}>
                        <td className={`num ${styles.colNum} ${styles.hideSm}`}>{l.LineNumber}</td>
                        <td className={styles.itemCell}>{nameByVariant[l.ProductVariantID] ?? doc.data?.line_names?.[l.ProductVariantID] ?? <span className={ui.muted}>{t("billing.itemN", { n: l.LineNumber })}</span>}</td>
                        <td className={`${styles.hsnCell} ${styles.hideSm}`}>{l.HSNSACCode || "—"}</td>
                        {isIndia ? (
                          <td className={`num ${styles.colRight} ${styles.hideSm}`}>
                            <LineGstRate hsnSacCode={l.HSNSACCode} />
                          </td>
                        ) : null}
                        <td className={`num ${styles.colRight}`}>
                          <EditableQty line={l} disabled={updateLine.isPending} onCommit={(quantity) => updateLine.mutate({ line: l, quantity })} />
                        </td>
                        <td className={`num ${styles.colRight} ${styles.hideSm}`}>{formatMoney(l.UnitPrice)}</td>
                        <td className={`num ${styles.colRight} ${styles.hideSm}`}>
                          <EditableDiscount line={l} disabled={updateLine.isPending} onCommit={(discount) => updateLine.mutate({ line: l, discount })} />
                        </td>
                        <td className={`num ${styles.colRight} ${styles.amountCell}`}>{formatMoney(l.LineTotal)}</td>
                        <td className={styles.colAction}>
                          <button
                            type="button"
                            className={styles.removeButton}
                            disabled={removeLine.isPending}
                            onClick={() => removeLine.mutate(l.ID)}
                            aria-label={t("billing.removeAria", { name: nameByVariant[l.ProductVariantID] ?? t("billing.lineN", { n: l.LineNumber }) })}
                            title={t("billing.removeTitle")}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={styles.gridTotalRow}>
                      <td className={styles.hideSm} />
                      <td>{t("billing.total")}</td>
                      <td className={styles.hideSm} />
                      {isIndia ? <td className={styles.hideSm} /> : null}
                      <td className={`num ${styles.colRight}`}>{lines.reduce((sum, l) => sum + Number(l.Quantity), 0)}</td>
                      <td className={styles.hideSm} />
                      <td className={styles.hideSm} />
                      <td className={`num ${styles.colRight} ${styles.amountCell}`}>
                        {formatMoney({ amount: String(runningSubtotal), currency: currencyCode })}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            <div className={styles.summaryBar}>
              <span className={styles.summaryCount}>
                {t("billing.itemCount", { count: lines.length })}
              </span>
              <div className={styles.summaryTotal}>
                <span>{grandTotal ? t("billing.grandTotal") : t("billing.subtotalNote")}</span>
                <strong className="num">{grandTotal ? formatMoney(grandTotal) : formatMoney({ amount: String(runningSubtotal), currency: currencyCode })}</strong>
              </div>
            </div>
            <div className={ui.formActions}>
              <button type="button" className={ui.btnSecondary} onClick={() => navigate({ to: "/sales" })}>
                {t("billing.hold")}
              </button>
              <button
                type="button"
                className={ui.btnPrimary}
                disabled={lines.length === 0 || finalize.isPending}
                onClick={() => finalize.mutate()}
              >
                {/* Always just "Finalize sale" here, regardless of
                    document type — whether an e-Way Bill is actually
                    needed depends on the finalized invoice's value vs.
                    the GST threshold (org-configurable, GstPage), which
                    isn't known until FinalizeDocument runs its real tax
                    calculation server-side. Claiming "…continue to
                    e-Way Bill" on every eligible document type
                    regardless of value overpromised a step most small
                    sales never need. The invoice detail page's
                    EwayBillCard already does the real, accurate
                    threshold check and only offers e-Way Bill actions
                    when eligibility.Requirement isn't NOT_REQUIRED. */}
                {finalize.isPending ? t("billing.saving") : t("billing.finalize")}
              </button>
            </div>
            {finalize.isError ? (
              <p className={styles.errorText} role="alert">
                {finalize.error instanceof ApiError ? finalize.error.message : t("billing.finalizeFailed")}
              </p>
            ) : null}
            {updateLine.isError ? (
              <p className={styles.errorText} role="alert">
                {updateLine.error instanceof ApiError ? updateLine.error.message : t("billing.updateFailed")}
              </p>
            ) : null}
            {removeLine.isError ? (
              <p className={styles.errorText} role="alert">
                {removeLine.error instanceof ApiError ? removeLine.error.message : t("billing.removeFailed")}
              </p>
            ) : null}
          </div>
        </>

      <QuickAddItemModal open={newItemOpen} onOpenChange={setNewItemOpen} defaultName={chargePreset || productQuery.trim()} onCreated={addNewItem} />
      <QuickAddPartyModal
        open={quickAddOpen}
        onOpenChange={setQuickAddOpen}
        partyType="CUSTOMER"
        currencyCode={companyCurrency(org)}
        initialLegalName={customerQuery.trim()}
        onCreated={(party) => {
          setCustomer(party);
          setPlaceOfSupplyOverride(null);
          setCustomerQuery("");
          setShowCustomerResults(false);
        }}
      />
    </div>
  );
}

/** Due date for an invoice issued today with the given payment terms (RFC 3339, midnight UTC of the local date). */
function dueDateFor(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T00:00:00Z`;
}
