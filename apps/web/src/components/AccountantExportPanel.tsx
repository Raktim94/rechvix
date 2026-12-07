import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { api, apiUrl } from "../lib/api-client";
import type { LegalEntity } from "../lib/useOrgContext";
import ui from "./ui.module.css";
import layout from "../pages/DashboardPage.module.css";

interface ExportReview {
 status: string;
 document_count: number;
 snapshot_at: string;
 checks: { severity: string; code: string; document?: string; message: string }[];
 boxes: { code: string; label: string; amount: string; status: string; note: string }[];
}
function localDate(d: Date): string {
 return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
/** The only year the backend's tax mappings are verified for (internal/modules/reporting/app/accountant.go). */
const MAPPING_YEAR = 2026;
function previousMonth(): {from: string; to: string} {
 const now = new Date();
 const from = new Date(now.getFullYear(), now.getMonth()-1, 1);
 const to = new Date(now.getFullYear(), now.getMonth(), 0);
 // Outside the verified year, start on the nearest period that can be generated rather than one the server rejects.
 if (from.getFullYear() > MAPPING_YEAR) return { from: `${MAPPING_YEAR}-12-01`, to: `${MAPPING_YEAR}-12-31` };
 if (from.getFullYear() < MAPPING_YEAR) return { from: `${MAPPING_YEAR}-01-01`, to: `${MAPPING_YEAR}-01-31` };
 return { from: localDate(from), to: localDate(to) };
}

/** No government credentials or submission action: downloads stay within the
 * authenticated company and all generated files carry the same review checks. */
export function AccountantExportPanel({ company }: { company: LegalEntity }) {
  const { t } = useTranslation();
 const initial = previousMonth();
 const [from,setFrom] = useState(initial.from);
 const [to,setTo] = useState(initial.to);
 const query = new URLSearchParams({legal_entity_id:company.ID,from,to});
 const path = `/reports/tax/accountant-package?${query}`;
 const review = useMutation({mutationFn:()=>api.get<ExportReview>(path)});
 const country = company.CountryCode || "IN";
 if (!["IN","ES","GB","US"].includes(country)) return null;
 const errors = review.data?.checks.filter(c=>c.severity==="ERROR") ?? [];
 const updateFrom = (v:string)=>{setFrom(v);review.reset();};
 const updateTo = (v:string)=>{setTo(v);review.reset();};
 return <section className={layout.panel} aria-labelledby="accountant-export-heading">
  <h2 id="accountant-export-heading">{t("accountantExport.filesForYourAccountant")}</h2>
  <p className={ui.muted}>{company.LegalName}: sales, purchases, tax calculations, credit notes, reconciliation and {country==="ES" ? "Modelo 303 worksheets" : country==="GB" ? "VAT return worksheets" : country==="IN" ? "GST worksheets and eligible offline-tool CSVs" : "state-by-state sales-tax schedules"}. No return is submitted.</p>
  <form onSubmit={e=>{e.preventDefault();review.mutate();}}>
   <div className={ui.formGrid}>
    <div className={ui.field}><label htmlFor="accountant-from">{t("accountantExport.periodStart")}</label><input id="accountant-from" type="date" className={ui.input} required min={`${MAPPING_YEAR}-01-01`} max={to||`${MAPPING_YEAR}-12-31`} value={from} disabled={review.isPending} onChange={e=>updateFrom(e.target.value)} /></div>
    <div className={ui.field}><label htmlFor="accountant-to">{t("accountantExport.periodEnd")}</label><input id="accountant-to" type="date" className={ui.input} required min={from||`${MAPPING_YEAR}-01-01`} max={`${MAPPING_YEAR}-12-31`} value={to} disabled={review.isPending} onChange={e=>updateTo(e.target.value)} /></div>
   </div>
   <p className={ui.muted} style={{ marginTop: 8 }}>Tax mappings are verified for {MAPPING_YEAR} only, so periods must fall inside {MAPPING_YEAR}. Other years become available once their mappings are verified.</p>
   <div className={ui.formActions} style={{ marginTop: 12, flexWrap: "wrap", justifyContent: "flex-start", gap: 8 }}>
    <button type="submit" className={ui.btnPrimary} disabled={!from||!to||from>to||review.isPending}>{review.isPending ? "Checking records…" : "Check accountant package"}</button>
    {review.data ? <><a className={ui.btnPrimary} href={apiUrl(path+"&format=zip")}>{t("accountantExport.downloadCaPackage")}</a><a className={ui.btnSecondary} href={apiUrl(path+"&format=xlsx")}>{t("accountantExport.workbookOnly")}</a></> : null}
   </div>
  </form>
  {review.isError ? <p role="alert">{review.error instanceof Error ? review.error.message : "Could not prepare the package. Try again."}</p> : null}
  {review.data ? <div>
   <p role="status">{review.data.document_count} finalized documents · {errors.length ? `${errors.length} issues need attention` : "Ready for accountant review"}. Files include the review checklist.</p>
   {country==="IN"&&errors.length ? <p role="alert">{t("accountantExport.gstImportCsvsAreWithheld")}</p> : null}
   <details><summary>Review checks ({review.data.checks.length})</summary><ul>{review.data.checks.map((c,i)=><li key={`${c.code}-${i}`}><strong>{c.severity}{c.document ? ` · ${c.document}` : ""}:</strong> {c.message}</li>)}</ul></details>
   <details><summary>{t("accountantExport.worksheet")}</summary><div className={ui.tableScroll} tabIndex={0}><table className={ui.table}><thead><tr><th scope="col">{t("accountantExport.field")}</th><th scope="col">{t("accountantExport.description")}</th><th scope="col">{t("accountantExport.recordedCalculation")}</th></tr></thead><tbody>{review.data.boxes.map(b=><tr key={b.code}><td>{b.code}</td><td>{b.label}</td><td>{b.amount||"CA input required"}</td></tr>)}</tbody></table></div></details>
  </div> : null}
 </section>;
}
