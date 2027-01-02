import { useMutation, useQuery } from "@tanstack/react-query";
import i18n from "../../i18n";
import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUnsavedWork } from "../../lib/useUnsavedWork";
import { QuickAddItemModal, type NewItem } from "../../components/QuickAddItemModal";
import { QuickAddPartyModal } from "../../components/QuickAddPartyModal";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import type { Party } from "../../lib/partyTypes";
import { useOrgContext, companyCurrency } from "../../lib/useOrgContext";
import layout from "../DashboardPage.module.css";
import styles from "./PurchaseEntry.module.css";

interface LookupResult {
  ProductID: string;
  ProductName: string;
  HSNSACCode: string;
  ProductVariantID: string;
  SKUCode: string;
  QuantityOnHand: string;
  UnitPrice: { amount: string; currency: string } | null;
}

interface Row {
  key: number;
  query: string;
  variantId: string;
  productId: string;
  name: string;
  unitId: string;
  unitCode: string;
  qty: string;
  rate: string;
  discount: string;
  taxRate: string;
}

const COLS = ["item", "qty", "rate", "discount"] as const;
let rowKey = 1;
const blankRow = (): Row => ({ key: rowKey++, query: "", variantId: "", productId: "", name: "", unitId: "", unitCode: "", qty: "1", rate: "", discount: "", taxRate: "" });

const num = (s: string) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Net unit price after the line discount, rounded to the currency's two places. */
const netRate = (r: Row) => Math.round(num(r.rate) * (1 - Math.min(num(r.discount), 100) / 100) * 100) / 100;
const lineAmount = (r: Row) => Math.round(num(r.qty) * netRate(r) * 100) / 100;

/** Vyapar-style multi-row purchase entry: pick the supplier, type items
 * down a grid (Enter walks item → qty → rate → discount → next row), add a
 * brand-new item or supplier without leaving, then Save. */
/** Pins a dropdown to its anchor with fixed positioning so a scrolling table
 * or panel can never clip it; opens upward when there is no room below. */
function placeMenu(ul: HTMLUListElement | null) {
  const anchor = ul?.parentElement;
  if (!ul || !anchor) return;
  const a = anchor.getBoundingClientRect();
  ul.style.position = "fixed";
  ul.style.left = `${a.left}px`;
  ul.style.minWidth = `${a.width}px`;
  const h = Math.min(ul.scrollHeight, 280);
  const below = window.innerHeight - a.bottom;
  ul.style.top = below >= h + 8 || a.top < h + 8 ? `${a.bottom + 4}px` : `${a.top - h - 4}px`;
}

interface UnsavedPurchase {
  supplier: Party | null;
  billNo: string;
  billDate: string;
  rows: Row[];
  savedDocumentId: string;
}

export function PurchaseEntry({ onBack, onSaved }: { onBack: () => void; onSaved: (documentId: string) => void }) {
  const { t } = useTranslation();
  const org = useOrgContext();
  const currency = companyCurrency(org);
  const today = new Date().toISOString().slice(0, 10);

  const [supplier, setSupplier] = useState<Party | null>(null);
  const [supplierQuery, setSupplierQuery] = useState("");
  const [supplierOpen, setSupplierOpen] = useState(false);
  const [addSupplier, setAddSupplier] = useState(false);
  const [billNo, setBillNo] = useState("");
  const [billDate, setBillDate] = useState(today);
  const [rows, setRows] = useState<Row[]>(() => [blankRow(), blankRow()]);
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const [results, setResults] = useState<LookupResult[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [itemModal, setItemModal] = useState<{ rowKey: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cells = useRef(new Map<string, HTMLInputElement>());
  const supplierBox = useRef<HTMLDivElement>(null);
  // Set once the server has created the bill, so a retry after a power cut is not blind.
  const [savedDocumentId, setSavedDocumentId] = useState("");

  const unsaved = useUnsavedWork<UnsavedPurchase>({
    kind: "purchase",
    dirty: !!supplier || !!billNo.trim() || rows.some((r) => r.query.trim()),
    label: [supplier?.LegalName, billNo.trim()].filter(Boolean).join(" · "),
    data: { supplier, billNo, billDate, rows, savedDocumentId },
    restore: (d) => {
      rowKey = Math.max(rowKey, ...d.rows.map((r) => r.key + 1));
      setSupplier(d.supplier);
      setBillNo(d.billNo);
      setBillDate(d.billDate);
      setRows(d.rows);
      setSavedDocumentId(d.savedDocumentId);
      if (!d.savedDocumentId) return;
      api
        .get<{ document: { Status: string } }>(`/purchases/documents/${d.savedDocumentId}`)
        .then(({ document }) => {
          if (document.Status === "DRAFT") setError(t("unsaved.partlySaved"));
          else {
            unsaved.done();
            onSaved(d.savedDocumentId);
          }
        })
        .catch(() => setError(t("unsaved.partlySaved")));
    },
  });

  const suppliers = useQuery({
    queryKey: ["supplier-search", supplierQuery],
    queryFn: () => api.getListField<Party>(`/contacts/parties?q=${encodeURIComponent(supplierQuery)}`, "parties"),
    enabled: supplierOpen,
  });

  const activeQuery = rows.find((r) => r.key === activeRow)?.query ?? "";
  function lookup(q: string) {
    const params = new URLSearchParams({ q });
    if (org.warehouse) params.set("warehouse_id", org.warehouse.ID);
    return api.get<{ results: LookupResult[] | null }>(`/sales/billing-lookup?${params.toString()}`).then((res) => res.results ?? []);
  }
  useEffect(() => {
    if (activeRow === null) return;
    let stale = false;
    const handle = setTimeout(() => {
      lookup(activeQuery)
        .then((r) => {
          if (stale) return;
          setResults(r);
          setHighlight(0);
        })
        .catch(() => !stale && setResults([]));
    }, 150);
    return () => {
      stale = true;
      clearTimeout(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuery, activeRow, org.warehouse]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (supplierBox.current && !supplierBox.current.contains(e.target as Node)) setSupplierOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const filled = rows.filter((r) => r.variantId);
  const subtotal = filled.reduce((s, r) => s + num(r.qty) * num(r.rate), 0);
  const total = filled.reduce((s, r) => s + lineAmount(r), 0);
  const discountTotal = subtotal - total;

  function patch(key: number, p: Partial<Row>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  }
  function focusCell(key: number, col: (typeof COLS)[number]) {
    const el = cells.current.get(`${key}:${col}`);
    if (el) el.focus();
    else requestAnimationFrame(() => cells.current.get(`${key}:${col}`)?.focus());
  }
  function focusFirstItem() {
    const first = rows[0];
    if (first) focusCell(first.key, "item");
  }
  function nextRow(key: number) {
    const i = rows.findIndex((r) => r.key === key);
    const following = rows[i + 1];
    if (following) return following.key;
    const fresh = blankRow();
    setRows((rs) => [...rs, fresh]);
    return fresh.key;
  }

  async function chooseItem(key: number, r: LookupResult) {
    const product = await api.get<{ BaseUOMID: string }>(`/catalogue/products/${r.ProductID}`);
    const units = await api.getListField<{ ID: string; Code: string }>("/catalogue/units", "units_of_measure");
    patch(key, {
      query: r.ProductName,
      name: r.ProductName,
      variantId: r.ProductVariantID,
      productId: r.ProductID,
      unitId: product.BaseUOMID,
      unitCode: units.find((u) => u.ID === product.BaseUOMID)?.Code ?? "",
      // The catalogue knows the sale price; the purchase cost is whatever
      // this bill says, so only a sensible starting point is offered.
      rate: "",
    });
    setActiveRow(null);
    setResults([]);
    focusCell(key, "qty");
  }

  function applyNewItem(item: NewItem) {
    const key = itemModal?.rowKey;
    if (key === undefined) return;
    patch(key, { query: item.name, name: item.name, variantId: item.variantId, productId: item.productId, unitId: item.unitId, unitCode: item.unitCode, taxRate: item.taxRate });
    // "Save & add another" keeps the dialog open: the next new item lands
    // in the following row instead of overwriting this one.
    setItemModal({ rowKey: nextRow(key), name: "" });
    focusCell(key, "qty");
  }

  const save = useMutation({
    mutationFn: async (finalize: boolean) => {
      if (!supplier) throw new Error("Choose a supplier first.");
      if (!org.branch || !org.warehouse) throw new Error("Missing branch or warehouse. Check Settings.");
      if (filled.length === 0) throw new Error("Add at least one item.");
      const bad = filled.find((r) => num(r.qty) <= 0 || num(r.rate) < 0 || r.rate.trim() === "");
      if (bad) throw new Error(`Enter a quantity and a rate for ${bad.name}.`);
      const doc = await api.post<{ ID: string }>("/purchases/documents", {
        branch_id: org.branch.ID,
        warehouse_id: org.warehouse.ID,
        supplier_party_id: supplier.ID,
        document_type: "PURCHASE_INVOICE",
        currency_code: currency,
        supplier_invoice_number: billNo.trim(),
        supplier_invoice_date: billDate ? `${billDate}T00:00:00Z` : null,
        notes: discountTotal > 0 ? `Discount allowed: ${money(discountTotal)}` : "",
      });
      setSavedDocumentId(doc.ID);
      for (const r of filled) {
        await api.post(`/purchases/documents/${doc.ID}/lines`, {
          product_variant_id: r.variantId,
          unit_id: r.unitId,
          quantity: String(num(r.qty)),
          unit_price: netRate(r).toFixed(2),
          batch_code: "",
        });
      }
      if (finalize) await api.post(`/purchases/documents/${doc.ID}/finalize`);
      return doc.ID;
    },
    onSuccess: (id) => {
      unsaved.done();
      onSaved(id);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : i18n.t("msgs.purchaseEntry.couldNotSaveThisPurchase")),
  });

  // Ctrl+Enter saves from anywhere in the grid.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "Enter" && !save.isPending) {
        e.preventDefault();
        setError(null);
        save.mutate(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const supplierList = useMemo(() => suppliers.data ?? [], [suppliers.data]);

  function cellKey(key: number, col: (typeof COLS)[number]) {
    return (e: React.KeyboardEvent<HTMLInputElement>) => {
      const i = COLS.indexOf(col);
      if (col === "item") {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHighlight((h) => Math.min(h + 1, results.length - 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setHighlight((h) => Math.max(h - 1, 0));
        } else if (e.key === "Enter") {
          e.preventDefault();
          const row = rows.find((r) => r.key === key);
          if (row?.variantId && row.query === row.name) focusCell(key, "qty");
          else if (row?.query.trim()) {
            // Never trust the on-screen list here: a scanner or a fast
            // typist presses Enter before the debounced search has caught
            // up, so look the typed text up fresh.
            const typed = row.query.trim();
            void lookup(typed).then((fresh) => {
              const pick = fresh.length === 1 ? fresh[0] : results.length === fresh.length ? results[highlight] : fresh[0];
              if (pick) void chooseItem(key, pick);
              else setItemModal({ rowKey: key, name: typed });
            });
          }
        } else if (e.key === "Escape") {
          setActiveRow(null);
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const nextCol = COLS[i + 1];
        if (nextCol) focusCell(key, nextCol);
        else focusCell(nextRow(key), "item");
      }
    };
  }

  const remove = (key: number) => setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.key !== key) : [blankRow()]));

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("purchaseEntry.newPurchase")}</h1>
          <p className={layout.subtitle}>{t("purchaseEntry.pickTheSupplierTypeThe")}</p>
        </div>
        <button
          type="button"
          className={ui.btnSecondary}
          onClick={() => {
            if (filled.length === 0 || window.confirm("Discard this purchase? The items you entered will be lost.")) {
              unsaved.done();
              onBack();
            }
          }}
        >
          {t("purchaseEntry.backToList")}
        </button>
      </div>

      <div className={layout.panel}>
        <div className={styles.head}>
          <div className={`${ui.field} ${styles.supplier}`} ref={supplierBox}>
            <label htmlFor="pe-supplier">{t("purchaseEntry.supplier")}</label>
            {supplier ? (
              <div className={styles.picked}>
                <strong>{supplier.LegalName}</strong>
                <button type="button" className={ui.btnSecondary} onClick={() => setSupplier(null)}>
                  {t("purchaseEntry.change")}
                </button>
              </div>
            ) : (
              <>
                <input
                  id="pe-supplier"
                  className={ui.input}
                  role="combobox"
                  aria-expanded={supplierOpen}
                  aria-controls="pe-supplier-list"
                  autoComplete="off"
                  placeholder={t("purchaseEntry.searchByNameOrPhone")}
                  value={supplierQuery}
                  onFocus={() => setSupplierOpen(true)}
                  onChange={(e) => {
                    setSupplierQuery(e.target.value);
                    setSupplierOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (supplierList[0]) {
                        setSupplier(supplierList[0]);
                        setSupplierOpen(false);
                        focusFirstItem();
                      } else if (supplierQuery.trim()) setAddSupplier(true);
                    }
                  }}
                />
                {supplierOpen ? (
                  <ul id="pe-supplier-list" ref={placeMenu} className={styles.menu} role="listbox">
                    {supplierList.map((p) => (
                      <li key={p.ID} role="option" aria-selected="false">
                        <button
                          type="button"
                          className={styles.option}
                          onClick={() => {
                            setSupplier(p);
                            setSupplierOpen(false);
                            focusFirstItem();
                          }}
                        >
                          {p.LegalName}
                        </button>
                      </li>
                    ))}
                    {suppliers.isPending ? <li className={styles.hint}>{t("purchaseEntry.loading")}</li> : supplierList.length === 0 ? <li className={styles.hint}>{t("purchaseEntry.noSupplierFound")}</li> : null}
                    <li>
                      <button type="button" className={styles.addOption} onClick={() => setAddSupplier(true)}>
                        {t("tail.addParty")}{supplierQuery.trim() ? ` “${supplierQuery.trim()}”` : ""}
                      </button>
                    </li>
                  </ul>
                ) : null}
              </>
            )}
          </div>
          <div className={ui.field}>
            <label htmlFor="pe-billno">{t("purchaseEntry.supplierBillNumber")}</label>
            <input id="pe-billno" className={ui.input} value={billNo} onChange={(e) => setBillNo(e.target.value)} />
          </div>
          <div className={ui.field}>
            <label htmlFor="pe-billdate">{t("purchaseEntry.billDate")}</label>
            <input id="pe-billdate" type="date" className={ui.input} value={billDate} max={today} onChange={(e) => setBillDate(e.target.value)} />
          </div>
        </div>
      </div>

      <div className={layout.panel}>
        <div className={ui.tableScroll}>
          <table className={`${ui.table} ${styles.grid}`}>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col" className={styles.itemCol}>
                  {t("purchaseEntry.item")}
                </th>
                <th scope="col">{t("purchaseEntry.qty")}</th>
                <th scope="col">{t("purchaseEntry.unit")}</th>
                <th scope="col">{t("purchaseEntry.rateBeforeDiscount")}</th>
                <th scope="col">{t("purchaseEntry.discount")}</th>
                <th scope="col" className="num">
                  {t("purchaseEntry.amount")}
                </th>
                <th scope="col">
                  <span className="srOnly">{t("purchaseEntry.remove")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, idx) => (
                <tr key={r.key}>
                  <td className="num">{idx + 1}</td>
                  <td className={styles.itemCell}>
                    <input
                      ref={(el) => {
                        if (el) cells.current.set(`${r.key}:item`, el);
                      }}
                      className={ui.input}
                      aria-label={`Item, row ${idx + 1}`}
                      role="combobox"
                      aria-expanded={activeRow === r.key}
                      autoComplete="off"
                      placeholder={t("purchaseEntry.typeAnItemNameOr")}
                      value={r.query}
                      onFocus={() => setActiveRow(r.key)}
                      onChange={(e) => patch(r.key, { query: e.target.value, variantId: "", name: "" })}
                      onKeyDown={cellKey(r.key, "item")}
                    />
                    {activeRow === r.key && !r.variantId ? (
                      <ul ref={placeMenu} className={styles.menu} role="listbox">
                        {results.map((x, i) => (
                          <li key={x.ProductVariantID} role="option" aria-selected={i === highlight}>
                            <button type="button" className={styles.option} data-active={i === highlight} onMouseDown={(e) => e.preventDefault()} onClick={() => void chooseItem(r.key, x)}>
                              <span>{x.ProductName}</span>
                              <span className={ui.muted}>
                                {x.UnitPrice ? `Sale ${money(num(x.UnitPrice.amount))} · ` : ""}Stock {x.QuantityOnHand || "0"}
                              </span>
                            </button>
                          </li>
                        ))}
                        <li>
                          <button type="button" className={styles.addOption} onMouseDown={(e) => e.preventDefault()} onClick={() => setItemModal({ rowKey: r.key, name: r.query.trim() })}>
                            {t("tail.addNewItem")}{r.query.trim() ? ` “${r.query.trim()}”` : ""}
                          </button>
                        </li>
                      </ul>
                    ) : null}
                  </td>
                  <td>
                    <input
                      ref={(el) => {
                        if (el) cells.current.set(`${r.key}:qty`, el);
                      }}
                      className={ui.input}
                      aria-label={`Quantity, row ${idx + 1}`}
                      inputMode="decimal"
                      value={r.qty}
                      onChange={(e) => patch(r.key, { qty: e.target.value.replace(/[^\d.]/g, "") })}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={cellKey(r.key, "qty")}
                    />
                  </td>
                  <td>{r.unitCode || "—"}</td>
                  <td>
                    <input
                      ref={(el) => {
                        if (el) cells.current.set(`${r.key}:rate`, el);
                      }}
                      className={ui.input}
                      aria-label={`Rate, row ${idx + 1}`}
                      inputMode="decimal"
                      value={r.rate}
                      onChange={(e) => patch(r.key, { rate: e.target.value.replace(/[^\d.]/g, "") })}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={cellKey(r.key, "rate")}
                    />
                  </td>
                  <td>
                    <input
                      ref={(el) => {
                        if (el) cells.current.set(`${r.key}:discount`, el);
                      }}
                      className={ui.input}
                      aria-label={`Discount percent, row ${idx + 1}`}
                      inputMode="decimal"
                      value={r.discount}
                      onChange={(e) => patch(r.key, { discount: e.target.value.replace(/[^\d.]/g, "") })}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={cellKey(r.key, "discount")}
                    />
                  </td>
                  <td className="num">{r.variantId ? money(lineAmount(r)) : "—"}</td>
                  <td>
                    <button type="button" className={styles.remove} aria-label={`Remove row ${idx + 1}`} onClick={() => remove(r.key)}>
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={styles.foot}>
          <button type="button" className={ui.btnSecondary} onClick={() => focusCell(nextRow(rows[rows.length - 1]?.key ?? 0), "item")}>
            {t("tail.addRow")}
          </button>
          <dl className={styles.totals}>
            {discountTotal > 0 ? (
              <>
                <dt>{t("purchaseEntry.discount")}</dt>
                <dd>− {money(discountTotal)}</dd>
              </>
            ) : null}
            <dt>{t("purchaseEntry.totalBeforeTax")}</dt>
            <dd>
              <strong>{money(total)}</strong> {currency}
            </dd>
          </dl>
        </div>
        <p className={ui.muted}>{t("purchaseEntry.gstNote")}</p>
      </div>

      {error ? (
        <p role="alert" style={{ color: "var(--color-negative)" }}>
          {error}
        </p>
      ) : null}
      <div className={ui.formActions}>
        <button
          type="button"
          className={ui.btnSecondary}
          disabled={save.isPending}
          onClick={() => {
            setError(null);
            save.mutate(false);
          }}
        >
          {t("purchaseEntry.saveAsDraft")}
        </button>
        <button
          type="button"
          className={ui.btnPrimary}
          disabled={save.isPending}
          onClick={() => {
            setError(null);
            save.mutate(true);
          }}
        >
          {save.isPending ? "Saving…" : i18n.t("msgs.purchaseEntry.savePurchase")}
        </button>
      </div>

      <QuickAddPartyModal
        open={addSupplier}
        onOpenChange={setAddSupplier}
        partyType="SUPPLIER"
        currencyCode={currency}
        initialLegalName={supplierQuery.trim()}
        onCreated={(p) => {
          setSupplier(p);
          setSupplierOpen(false);
          setSupplierQuery("");
        }}
      />
      <QuickAddItemModal open={itemModal !== null} onOpenChange={(o) => !o && setItemModal(null)} defaultName={itemModal?.name} onCreated={applyNewItem} />
    </div>
  );
}
