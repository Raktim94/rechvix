import { useTranslation } from "react-i18next";
import { formatLocale } from "../i18n";
import { apiUrl } from "../lib/api-client";
import { useReportTable, withFormat } from "../lib/useReportTable";
import layout from "../pages/DashboardPage.module.css";
import ui from "./ui.module.css";

/** Report cells arrive as plain strings. Pure numbers get locale grouping
 * (display only — nothing is recomputed) and right alignment; anything
 * else (names, SKUs, dates, codes) stays left-aligned in the normal font.
 * Identifier-like columns are never grouped, so SKU "5000" or HSN "7318"
 * are not turned into "5,000". */
const IDENTIFIER_HEADER = /sku|code|hsn|sac|number|no\.?$|id$|gstin|phone|pin|year/i;
const NUMERIC = /^-?\d+(\.\d+)?$/;
/** A column of database identifiers (a "Party ID" next to the party's name) means nothing to a person reading the screen. It is left out of the
 * table; the CSV, Excel and PDF exports still carry it for anyone matching records elsewhere. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Status / type columns arrive as database enums ("TAX_INVOICE", "FINALIZED"); show them as words. Display only — exports keep the raw value. */
const ENUM_HEADER = /^(status|type|document type|supply type)$/i;
const ENUM_VALUE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
function humanizeEnum(value: string, header: string): string {
  if (!ENUM_HEADER.test(header) || !ENUM_VALUE.test(value) || /^B2[BC]$/.test(value)) return value;
  const words = value.toLowerCase().split("_").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function formatCell(value: string, header: string): { text: string; numeric: boolean } {
  value = humanizeEnum(value, header);
  if (!NUMERIC.test(value) || IDENTIFIER_HEADER.test(header)) return { text: value, numeric: false };
  const decimals = value.includes(".") ? (value.split(".")[1] ?? "").length : 0;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return { text: value, numeric: true };
  return {
    text: n.toLocaleString(formatLocale(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals }),
    numeric: true,
  };
}

// One generic renderer for every report table in the app (Inventory,
// Purchases, Accounting, GST, Reports) — each screen just points this at
// a path instead of hand-building a table per report.
export function ReportTable({ path, emptyLabel }: { path: string; emptyLabel?: string }) {
  const { t } = useTranslation();
  const query = useReportTable(path);
  const headerLabel = (h: string) => t(`reportHeader.${h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`, { defaultValue: h });
  const cellLabel = (text: string, raw: string, header: string) =>
    raw !== text && ENUM_HEADER.test(header) ? t([`salesList.type.${raw}`, `purchases.type.${raw}`, `salesList.status.${raw}`], { defaultValue: text }) : text;

  if (query.isPending) {
    return <div className={layout.skeleton} style={{ height: 120 }} aria-hidden="true" />;
  }
  if (query.isError) {
    return (
      <p className={layout.errorState} role="alert">
        {t("report.loadFailed")}
      </p>
    );
  }
  const headers = query.data.headers ?? [];
  const rows = query.data.rows ?? [];
  // A column is numeric when every non-empty cell is, so headers align with their figures.
  const numericCols = headers.map((h, j) => rows.length > 0 && rows.every((r) => !String(r[j] ?? "") || formatCell(String(r[j]), h).numeric));
  if (rows.length === 0) {
    return <p className={layout.emptyState}>{emptyLabel ?? t("report.nothing")}</p>;
  }
  const shown = headers.map((_, j) => j).filter((j) => !(/\bid$/i.test(headers[j] ?? "") && rows.every((r) => UUID.test(String(r[j] ?? "")))));
  return (
    <div>
      <div className={ui.exportRow}>
        <span className={ui.exportLabel}>{t("report.export")}</span>
        <a className={ui.btnSecondary} href={apiUrl(withFormat(path, "csv"))}>
          CSV
        </a>
        <a className={ui.btnSecondary} href={apiUrl(withFormat(path, "xlsx"))}>
          Excel
        </a>
        <a className={ui.btnSecondary} href={apiUrl(withFormat(path, "pdf"))}>
          PDF
        </a>
      </div>
      <div className={ui.tableScroll} tabIndex={0}>
        <table className={ui.table}>
          <thead>
            <tr>
              {shown.map((i) => (
                <th key={i} scope="col" style={numericCols[i] ? { textAlign: "right" } : undefined}>{headerLabel(headers[i] ?? "")}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {shown.map((j) => {
                  const cell = row[j];
                  const f = formatCell(String(cell ?? ""), headers[j] ?? "");
                  return (
                    <td key={j} className={f.numeric ? "num" : undefined} style={f.numeric ? { textAlign: "right" } : undefined}>
                      {cellLabel(f.text, String(cell ?? ""), headers[j] ?? "")}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
