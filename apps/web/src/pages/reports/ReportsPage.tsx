import ReactECharts from "echarts-for-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isValidRange, periodFor, withPeriod, type Period, type PeriodKey } from "../../lib/period";
import ui from "../../components/ui.module.css";
import { ReceivablesPanel } from "../../components/ReceivablesPanel";
import { ReportTable } from "../../components/ReportTable";
import { formatMoney, moneyToApproxNumber } from "../../lib/money";
import { useCompanyCurrency, useOrgContext } from "../../lib/useOrgContext";
import { chartPalette } from "../../lib/chartColors";
import { useReportTable, withLegalEntity } from "../../lib/useReportTable";
import { useTheme } from "../../theme/useTheme";
import layout from "../DashboardPage.module.css";

const PERIOD_KEYS: PeriodKey[] = ["30d", "month", "lastMonth", "quarter", "fy", "custom"];

export function ReportsPage() {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const dark = theme === "dark";
  const org = useOrgContext();
  const legalEntityId = org.legalEntity?.ID;
  const [key, setKey] = useState<PeriodKey>("30d");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const country = org.legalEntity?.CountryCode;
  // null = fall back to the server default (last 30 days) while a custom range is incomplete.
  const period: Period | null =
    key === "custom" ? (isValidRange(customFrom, customTo) ? { from: customFrom, to: customTo } : null) : periodFor(key, new Date(), country);

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("reports.title")}</h1>
          <p className={layout.subtitle}>
            {t("reports.subtitle")}
            {period ? ` · ${t("reports.range", { from: period.from, to: period.to })}` : ` · ${t("reports.last30")}`}
          </p>
        </div>
      </div>

      <div className={ui.segmented} role="group" aria-label={t("reports.periodLabel")} style={{ marginBottom: 0 }}>
        {PERIOD_KEYS.map((pk) => (
          <button key={pk} type="button" className={ui.segment} aria-pressed={key === pk} onClick={() => setKey(pk)}>
            {pk === "fy" ? (country === "IN" ? t("reports.period.fyIndia") : t("reports.period.fy")) : t(`reports.period.${pk}`)}
          </button>
        ))}
      </div>
      {key === "custom" ? (
        <div className={ui.toolbar} style={{ gap: 12 }}>
          <label className={ui.muted} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {t("reports.from")}
            <input type="date" className={ui.input} value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)} />
          </label>
          <label className={ui.muted} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {t("reports.to")}
            <input type="date" className={ui.input} value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} />
          </label>
          {!period ? <span className={ui.muted}>{t("reports.chooseDates")}</span> : null}
        </div>
      ) : null}

      <div className={layout.panel}>
        <h2>{t("reports.topProducts")}</h2>
        <GrossProfitChart dark={dark} legalEntityId={legalEntityId} period={period} />
      </div>

      <div className={layout.panel}>
        <h2>{t("reports.salesInvoices")}</h2>
        <ReportTable path={withPeriod(withLegalEntity("/reports/sales/invoices?format=json", legalEntityId), period)} />
      </div>
      <div className={layout.panel}>
        <h2>{t("reports.grossProfit")}</h2>
        <ReportTable path={withPeriod(withLegalEntity("/reports/sales/gross-profit?format=json", legalEntityId), period)} />
      </div>

      <div className={layout.panel}>
        <h2>{t("reports.purchasesByDay")}</h2>
        <PurchaseSummaryChart dark={dark} legalEntityId={legalEntityId} period={period} />
      </div>
      <div className={layout.panel}>
        <h2>{t("reports.purchaseSummary")}</h2>
        <ReportTable path={withPeriod(withLegalEntity("/reports/purchases/summary?format=json", legalEntityId), period)} />
      </div>
      <div className={layout.panel}>
        <h2>{t("reports.purchaseDocuments")}</h2>
        <ReportTable path={withPeriod(withLegalEntity("/reports/purchases/documents?format=json", legalEntityId), period)} emptyLabel={t("reports.noPurchases")} />
      </div>
      <div className={layout.panel}>
        <h2>{t("reports.stockMovements")}</h2>
        <ReportTable path={withPeriod(withLegalEntity("/reports/inventory/movements?format=json", legalEntityId), period)} emptyLabel={t("reports.noMovements")} />
      </div>

      {/* Trial balance/receivables/payables also live on Accounting
          (alongside the chart of accounts they're derived from) — shown
          here too since "Reports" is where anyone actually goes looking
          for them; same ReportTable, same live data, just a second door
          into it rather than a duplicate implementation. NOT company-
          filtered (no withLegalEntity here) — journals/accounts have no
          cheap company join available yet, see
          reporting/pg.Repo.TrialBalance's own doc comment; these three
          stay organisation-wide on purpose. */}
      <div className={layout.panel}>
        <h2>{t("accounting.profitLoss")}</h2>
        <ReportTable path={withPeriod("/reports/accounting/profit-loss?format=json", period)} />
      </div>
      <div className={layout.panel}>
        <h2>{t("accounting.balanceSheet")}</h2>
        <ReportTable path="/reports/accounting/balance-sheet?format=json" />
      </div>
      <div className={layout.panel}>
        <h2>{t("accounting.trialBalance")}</h2>
        <ReportTable path="/reports/accounting/trial-balance?format=json" />
      </div>
      <div className={layout.panel}>
        <h2>{t("accounting.receivables")}</h2>
        <ReceivablesPanel />
      </div>
      <div className={layout.panel}>
        <h2>{t("accounting.payables")}</h2>
        <ReportTable path="/reports/accounting/payables?format=json" emptyLabel={t("accounting.noPayables")} />
      </div>
    </div>
  );
}

// Gross-profit rows: [Product, SKU, Qty Sold, Revenue, Approx COGS, Approx
// Profit] (internal/modules/reporting/httpapi/reports.go's grossProfit).
// Top 8 by profit, revenue vs. profit as two categorical bars per product
// — magnitude comparison across products, not a trend, so grouped bars
// beat a line here.
function GrossProfitChart({ dark, legalEntityId, period }: { dark: boolean; legalEntityId: string | undefined; period: Period | null }) {
  const { t } = useTranslation();
  const currency = useCompanyCurrency();
  const query = useReportTable(withPeriod(withLegalEntity("/reports/sales/gross-profit?format=json", legalEntityId), period));

  if (query.isPending) {
    return <div className={layout.skeleton} style={{ height: 280 }} aria-hidden="true" />;
  }
  if (query.isError) {
    return (
      <p className={layout.errorState} role="alert">
        {t("reports.gpFailed")}
      </p>
    );
  }
  const rows = query.data.rows ?? [];
  if (rows.length === 0) {
    return <p className={layout.emptyState}>{t("reports.gpEmpty")}</p>;
  }

  const top = [...rows]
    .sort((a, b) => Number(b[5] ?? 0) - Number(a[5] ?? 0))
    .slice(0, 8)
    .reverse(); // echarts category axis renders bottom-to-top; reverse so #1 lands on top

  const products = top.map((r) => r[0] ?? "");
  const revenue = top.map((r) => moneyToApproxNumber({ amount: r[3] ?? "0", currency }));
  const profit = top.map((r) => moneyToApproxNumber({ amount: r[5] ?? "0", currency }));

  const { accent: profitColor, text: revenueColor, grid: gridColor } = chartPalette(dark);
  const textColor = revenueColor;

  const option = {
    // bottom leaves room for the axis labels AND the legend beneath them
    grid: { left: 140, right: 24, top: 8, bottom: 64 },
    legend: {
      data: ["Revenue", "Profit"],
      bottom: 0,
      textStyle: { color: textColor, fontFamily: "Source Sans 3" },
    },
    xAxis: {
      type: "value" as const,
      splitLine: { lineStyle: { color: gridColor } },
      axisLabel: { color: textColor, fontFamily: "Source Sans 3" },
    },
    yAxis: {
      type: "category" as const,
      data: products,
      axisLine: { lineStyle: { color: gridColor } },
      axisLabel: { color: textColor, fontFamily: "Source Sans 3" },
    },
    tooltip: { trigger: "axis" as const, axisPointer: { type: "shadow" as const } },
    series: [
      { name: t("reports.revenue"), type: "bar" as const, data: revenue, color: revenueColor, barGap: "10%" },
      { name: t("reports.profit"), type: "bar" as const, data: profit, color: profitColor },
    ],
  };

  return (
    <>
      <table className="srOnly">
        <caption>{t("reports.gpCaption")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("reports.product")}</th>
            <th scope="col">{t("reports.revenue")}</th>
            <th scope="col">{t("reports.approxProfit")}</th>
          </tr>
        </thead>
        <tbody>
          {top.map((r, i) => (
            <tr key={r[1] ?? i}>
              <td>{r[0]}</td>
              <td>{formatMoney({ amount: r[3] ?? "0", currency })}</td>
              <td>{formatMoney({ amount: r[5] ?? "0", currency })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div aria-hidden="true">
        <ReactECharts option={option} style={{ height: Math.max(280, top.length * 36 + 60) }} notMerge />
      </div>
    </>
  );
}

// Purchase-summary rows: [Key, Documents, Total], default group_by=day
// (same domain.GroupByDay default as the Dashboard's sales trend) —
// plotted as bars rather than the Dashboard's line so the two daily-trend
// charts in this app don't read as the same chart with different data.
function PurchaseSummaryChart({ dark, legalEntityId, period }: { dark: boolean; legalEntityId: string | undefined; period: Period | null }) {
  const { t } = useTranslation();
  const currency = useCompanyCurrency();
  const query = useReportTable(withPeriod(withLegalEntity("/reports/purchases/summary?format=json", legalEntityId), period));

  if (query.isPending) {
    return <div className={layout.skeleton} style={{ height: 260 }} aria-hidden="true" />;
  }
  if (query.isError) {
    return (
      <p className={layout.errorState} role="alert">
        {t("reports.psFailed")}
      </p>
    );
  }
  const rows = query.data.rows ?? [];
  if (rows.length === 0) {
    return <p className={layout.emptyState}>{t("reports.noPurchases")}</p>;
  }

  const keys = rows.map((r) => r[0] ?? "");
  const totals = rows.map((r) => moneyToApproxNumber({ amount: r[2] ?? "0", currency }));

  const { warning: accent, text: textColor, grid: gridColor } = chartPalette(dark);

  const option = {
    grid: { left: 48, right: 16, top: 24, bottom: 32 },
    xAxis: {
      type: "category" as const,
      data: keys,
      axisLine: { lineStyle: { color: gridColor } },
      axisLabel: { color: textColor, fontFamily: "Source Sans 3" },
    },
    yAxis: {
      type: "value" as const,
      splitLine: { lineStyle: { color: gridColor } },
      axisLabel: { color: textColor, fontFamily: "Source Sans 3" },
    },
    tooltip: { trigger: "axis" as const, axisPointer: { type: "shadow" as const } },
    series: [
      {
        type: "bar" as const,
        data: totals,
        color: accent,
        itemStyle: { borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 32,
      },
    ],
  };

  return (
    <>
      <table className="srOnly">
        <caption>{t("reports.psCaption", { count: rows.length })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("reports.periodCol")}</th>
            <th scope="col">{t("reports.documents")}</th>
            <th scope="col">{t("reports.total")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r[0] ?? i}>
              <td>{r[0]}</td>
              <td>{r[1]}</td>
              <td>{formatMoney({ amount: r[2] ?? "0", currency })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div aria-hidden="true">
        <ReactECharts option={option} style={{ height: 260 }} notMerge />
      </div>
    </>
  );
}
