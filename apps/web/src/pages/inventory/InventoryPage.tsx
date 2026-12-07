import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ReportTable } from "../../components/ReportTable";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { formatMoney } from "../../lib/money";
import { formatDate } from "../../lib/dates";
import { useCompanyCurrency, useOrgContext } from "../../lib/useOrgContext";
import { withLegalEntity } from "../../lib/useReportTable";
import layout from "../DashboardPage.module.css";

/** Mirrors internal/modules/sales/app.BillingLookup's result shape
 * (apps/web/src/pages/sales/BillingPage.tsx already trusts this exact
 * shape for the same product-search-plus-stock use case). */
interface LookupResult {
  ProductID: string;
  ProductName: string;
  HSNSACCode: string;
  ProductVariantID: string;
  SKUCode: string;
  QuantityOnHand: string;
  QuantityAvailable: string;
}
/** Mirrors internal/modules/inventory/domain.StockBalance. */
interface StockBalance {
  QuantityOnHand: string;
  QuantityReserved: string;
  AverageCost: string;
}
/** Mirrors internal/modules/inventory/domain.StockMovement. */
interface StockMovement {
  ID: string;
  MovementType: string;
  Quantity: string;
  ReferenceType: string;
  Notes: string;
  CreatedAt: string;
}

/** Selected product's stock card — current/reserved/available/average
 * cost, a movement timeline, and a manual adjustment form. None of
 * internal/modules/inventory's GET /inventory/balances, GET
 * /inventory/movements, or POST /inventory/adjustments had a frontend
 * caller before this — the whole module was reachable only via two
 * report tables (low-stock, valuation), never a real per-product view. */
function StockCard({ product, warehouseId, baseUOMID }: { product: LookupResult; warehouseId: string; baseUOMID: string }) {
  const { t } = useTranslation();
  const currency = useCompanyCurrency();
  const isIndia = (useOrgContext().legalEntity?.CountryCode ?? "IN") === "IN";
  const queryClient = useQueryClient();
  const [adjQty, setAdjQty] = useState("");
  const [adjType, setAdjType] = useState("ADJUSTMENT_IN");
  const [adjReason, setAdjReason] = useState("");

  const balanceKey = ["inventory-balance", warehouseId, product.ProductVariantID];
  const movementsKey = ["inventory-movements", warehouseId, product.ProductVariantID];

  const balance = useQuery({
    queryKey: balanceKey,
    queryFn: () => api.get<StockBalance>(`/inventory/balances?warehouse_id=${warehouseId}&product_variant_id=${product.ProductVariantID}`),
  });
  const movements = useQuery({
    queryKey: movementsKey,
    queryFn: () => api.getListField<StockMovement>(`/inventory/movements?warehouse_id=${warehouseId}&product_variant_id=${product.ProductVariantID}`, "movements"),
  });

  const adjust = useMutation({
    mutationFn: () =>
      api.post("/inventory/adjustments", {
        warehouse_id: warehouseId,
        reason: adjReason || t(`inventory.move.${adjType}`),
        notes: "",
        lines: [{ product_variant_id: product.ProductVariantID, unit_id: baseUOMID, quantity: adjQty, movement_type: adjType }],
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: balanceKey });
      void queryClient.invalidateQueries({ queryKey: movementsKey });
      void queryClient.invalidateQueries({ queryKey: ["report-table"] }); // low-stock/valuation tables
      setAdjQty("");
      setAdjReason("");
    },
  });

  const projection = useQuery({
    queryKey: ["stock-projection", warehouseId, product.ProductVariantID, balance.dataUpdatedAt],
    queryFn: () => api.get<{ committed_on_sales_orders: string; incoming_on_purchase_orders: string; projected_available: string }>(
      `/inventory/projection?warehouse_id=${warehouseId}&product_variant_id=${product.ProductVariantID}`),
  });
  // The low-stock level: the stock count at or below which this product shows up as running low (and on the dashboard).
  const policyKey = ["inventory-policy", warehouseId, product.ProductVariantID];
  const policy = useQuery({
    queryKey: policyKey,
    queryFn: () => api.get<{ reorder_level: string; safety_stock: string; allow_negative_stock: boolean }>(`/inventory/policies?warehouse_id=${warehouseId}&product_variant_id=${product.ProductVariantID}`),
  });
  const [level, setLevel] = useState<string | null>(null);
  const savePolicy = useMutation({
    mutationFn: () =>
      api.put("/inventory/policies", {
        warehouse_id: warehouseId,
        product_variant_id: product.ProductVariantID,
        reorder_level: level ?? policy.data?.reorder_level ?? "0",
        safety_stock: policy.data?.safety_stock ?? "0",
        allow_negative_stock: policy.data?.allow_negative_stock ?? false,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: policyKey });
      void queryClient.invalidateQueries({ queryKey: ["report-table"] });
      setLevel(null);
    },
  });
  const onHand = Number(balance.data?.QuantityOnHand ?? "0");
  const reserved = Number(balance.data?.QuantityReserved ?? "0");

  return (
    <div className={layout.panel}>
      <h2>
        {product.ProductName} <span className={ui.muted}>· {product.SKUCode}</span>
      </h2>
      <p className={layout.subtitle} style={{ marginBottom: 16 }}>
        {isIndia ? "HSN/SAC" : t("inventory.taxCategory")}: {product.HSNSACCode || "—"}
      </p>

      {balance.isPending ? (
        <div className={layout.skeleton} style={{ height: 60 }} aria-hidden="true" />
      ) : balance.isError ? (
        <p className={layout.errorState} role="alert">{t("inventory.stockLoadFailed")}</p>
      ) : (
        <div className={ui.formGrid} style={{ marginBottom: 20 }}>
          <div>
            <span className={ui.muted}>{t("inventory.current")}</span>
            <div className="num">{onHand}</div>
          </div>
          <div>
            <span className={ui.muted}>{t("inventory.reserved")}</span>
            <div className="num">{reserved}</div>
          </div>
          <div>
            <span className={ui.muted}>{t("inventory.available")}</span>
            <div className="num">{onHand - reserved}</div>
          </div>
          {projection.data && (Number(projection.data.committed_on_sales_orders) > 0 || Number(projection.data.incoming_on_purchase_orders) > 0) ? (
            <>
              <div>
                <span className={ui.muted}>{t("inventory.promised")}</span>
                <div className="num">{Number(projection.data.committed_on_sales_orders)}</div>
              </div>
              <div>
                <span className={ui.muted}>{t("inventory.expected")}</span>
                <div className="num">{Number(projection.data.incoming_on_purchase_orders)}</div>
              </div>
              <div>
                <span className={ui.muted}>{t("inventory.projected")}</span>
                <div className="num">{Number(projection.data.projected_available)}</div>
              </div>
            </>
          ) : null}
          <div>
            <span className={ui.muted}>{t("inventory.avgCost")}</span>
            <div className="num">{formatMoney({ amount: balance.data?.AverageCost ?? "0", currency })}</div>
          </div>
        </div>
      )}

      <h3 style={{ marginBottom: 8 }}>{t("inventory.lowLevelTitle")}</h3>
      <div className={ui.formGrid} style={{ marginBottom: 20 }}>
        <div className={ui.field}>
          <label htmlFor="reorder-level">{t("inventory.warnAt")}</label>
          <input
            id="reorder-level"
            className={ui.input}
            inputMode="decimal"
            value={level ?? (policy.data ? String(Number(policy.data.reorder_level)) : "")}
            onChange={(e) => setLevel(e.target.value.replace(/[^0-9.]/g, ""))}
          />
        </div>
        <button type="button" className={ui.btnSecondary} disabled={level === null || level === "" || savePolicy.isPending} onClick={() => savePolicy.mutate()}>
          {savePolicy.isPending ? t("inventory.saving") : t("inventory.saveLevel")}
        </button>
      </div>
      {savePolicy.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginBottom: 12 }}>
          {savePolicy.error instanceof ApiError ? savePolicy.error.message : t("inventory.saveLevelFailed")}
        </p>
      ) : null}

      <h3 style={{ marginBottom: 8 }}>{t("inventory.adjustTitle")}</h3>
      <div className={ui.formGrid}>
        <div className={ui.field}>
          <label htmlFor="adj-type">{t("inventory.adjType")}</label>
          <select id="adj-type" className={ui.select} value={adjType} onChange={(e) => setAdjType(e.target.value)}>
            <option value="ADJUSTMENT_IN">{t("inventory.adjIn")}</option>
            <option value="ADJUSTMENT_OUT">{t("inventory.adjOut")}</option>
            <option value="DAMAGE">{t("inventory.damaged")}</option>
            <option value="EXPIRY">{t("inventory.expired")}</option>
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="adj-qty">{t("inventory.quantity")}</label>
          <input id="adj-qty" className={ui.input} value={adjQty} onChange={(e) => setAdjQty(e.target.value)} placeholder="0" />
        </div>
        <div className={ui.field}>
          <label htmlFor="adj-reason">{t("inventory.reason")}</label>
          <input id="adj-reason" className={ui.input} value={adjReason} onChange={(e) => setAdjReason(e.target.value)} />
        </div>
        <button type="button" className={ui.btnSecondary} disabled={!adjQty || adjust.isPending} onClick={() => adjust.mutate()}>
          {adjust.isPending ? t("inventory.saving") : t("inventory.recordAdjustment")}
        </button>
      </div>
      {adjust.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
          {adjust.error instanceof ApiError ? adjust.error.message : t("inventory.adjustFailed")}
        </p>
      ) : null}

      <h3 style={{ margin: "20px 0 8px" }}>{t("inventory.recentMovements")}</h3>
      {movements.isPending ? (
        <div className={layout.skeleton} style={{ height: 120 }} aria-hidden="true" />
      ) : (movements.data ?? []).length === 0 ? (
        <p className={layout.emptyState}>{t("inventory.noMovements")}</p>
      ) : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th scope="col">{t("inventory.col.date")}</th>
                <th scope="col">{t("inventory.col.type")}</th>
                <th scope="col">{t("inventory.col.quantity")}</th>
                <th scope="col">{t("inventory.col.notes")}</th>
              </tr>
            </thead>
            <tbody>
              {(movements.data ?? []).map((m) => (
                <tr key={m.ID}>
                  <td>{formatDate(m.CreatedAt)}</td>
                  <td>{t(`inventory.move.${m.MovementType}`, { defaultValue: m.MovementType })}</td>
                  <td className="num">{m.Quantity}</td>
                  <td>{m.Notes || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function InventoryPage() {
  const { t } = useTranslation();
  const org = useOrgContext();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<{ result: LookupResult; baseUOMID: string } | null>(null);

  const lookup = useQuery({
    queryKey: ["inventory-lookup", query, org.warehouse?.ID],
    queryFn: () => api.get<{ results: LookupResult[] | null }>(`/sales/billing-lookup?q=${encodeURIComponent(query)}&warehouse_id=${org.warehouse?.ID}`),
    enabled: query.trim().length >= 2 && !!org.warehouse,
  });

  async function selectProduct(r: LookupResult) {
    const product = await api.get<{ BaseUOMID: string }>(`/catalogue/products/${r.ProductID}`);
    setSelected({ result: r, baseUOMID: product.BaseUOMID });
    setQuery("");
  }

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("inventory.title")}</h1>
          <p className={layout.subtitle}>{t("inventory.subtitle")}</p>
        </div>
        {/* This page could only ever search products that already existed —
            someone realising mid-stocktake that a product isn't in the
            system had to work out on their own that products are created
            over on Catalogue. */}
        <Link to="/catalogue" search={{ new: true }} className={ui.btnPrimary}>
          {t("inventory.newProduct")}
        </Link>
      </div>

      <div className={layout.panel}>
        <div className={ui.field} style={{ maxWidth: 420, position: "relative" }}>
          <label htmlFor="inventory-search">{t("inventory.searchLabel")}</label>
          <input
            id="inventory-search"
            className={ui.input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("inventory.searchPlaceholder")}
          />
          {lookup.data?.results?.length ? (
            <ul style={{ listStyle: "none", margin: "4px 0 0", padding: 0, border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)" }}>
              {lookup.data.results.map((r) => (
                <li key={r.ProductVariantID}>
                  <button type="button" className={ui.linkRowButton} style={{ padding: "8px 10px" }} onClick={() => void selectProduct(r)}>
                    {r.ProductName} <span className={ui.muted}>· {r.SKUCode} · {t("inventory.inStock", { count: Number(r.QuantityOnHand) })}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {selected ? (
        <StockCard product={selected.result} warehouseId={org.warehouse!.ID} baseUOMID={selected.baseUOMID} />
      ) : null}

      <div className={layout.panel}>
        <h2>{t("inventory.stockOnHand")}</h2>
        <ReportTable
          path={withLegalEntity("/reports/inventory/valuation?format=json", org.legalEntity?.ID)}
          emptyLabel={t("inventory.emptyStock")}
        />
        <p className={ui.muted} style={{ marginTop: "var(--space-3)" }}>
          {t("inventory.correctHint")}
        </p>
      </div>

      <div className={layout.panel}>
        <h2>{t("inventory.lowStock")}</h2>
        <ReportTable path={withLegalEntity("/reports/inventory/low-stock?format=json", org.legalEntity?.ID)} emptyLabel={t("inventory.nothingLow")} />
      </div>
    </div>
  );
}
