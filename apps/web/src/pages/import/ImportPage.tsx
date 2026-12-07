import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { ImportPanel } from "../../components/ImportPanel";
import ui from "../../components/ui.module.css";
import { api } from "../../lib/api-client";
import { useOrgContext } from "../../lib/useOrgContext";
import layout from "../DashboardPage.module.css";

interface HistoricalInvoice {
  id: string;
  kind: "SALE" | "PURCHASE";
  party_name: string;
  document_number: string;
  document_date: string;
  total: string;
  paid: string;
  due: string;
  currency: string;
}

const today = () => new Date().toISOString().slice(0, 10);

/** One guided place to bring a business over from Vyapar, Tally, Marg or a spreadsheet. The order matters: contacts and
 * items first, then opening balances (which put the books right), then past invoices (reference only). */
export function ImportPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const org = useOrgContext();
  const [asOf, setAsOf] = useState(today());
  const refresh = (...keys: string[]) => () => keys.forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("import.importYourData")}</h1>
          <p className={layout.subtitle}>{t("import.moveFromVyaparTallyMarg")}</p>
        </div>
      </div>

      <section className={layout.panel} aria-labelledby="how-heading">
        <h2 id="how-heading">{t("import.howToExportFromYour")}</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
          <div>
            <h3 style={{ fontSize: "1rem" }}>{t("import.vyapar")}</h3>
            <p className={ui.muted}>{t("import.exportYourPartyListItem")}</p>
          </div>
          <div>
            <h3 style={{ fontSize: "1rem" }}>{t("import.tallyPrimeErp9")}</h3>
            <p className={ui.muted}>{t("import.exportYourMastersAsXml")}</p>
          </div>
          <div>
            <h3 style={{ fontSize: "1rem" }}>{t("import.margBusyOrASheet")}</h3>
            <p className={ui.muted}>{t("import.anyCsvOrExcelFile")}</p>
          </div>
        </div>
      </section>

      <h2 style={{ margin: "8px 0 0" }}>{t("import.1CustomersAndSuppliers")}</h2>
      <ImportPanel
        title={t("import.customersAndSuppliers")}
        path="/contacts/parties/import"
        mapColumns
        defaultOpen
        columns={["legal_name", "party_type (CUSTOMER/SUPPLIER/BOTH)", "currency_code", "phone", "email"]}
        sampleRows={[{ legal_name: "Asha General Stores", party_type: "CUSTOMER", currency_code: "INR", phone: "9876543210", email: "asha@example.com" }]}
        onImported={refresh("parties")}
      />

      <h2 style={{ margin: "8px 0 0" }}>{t("import.2ItemsAndOpeningStock")}</h2>
      <ImportPanel
        title={t("import.items")}
        path="/catalogue/products/import"
        mapColumns
        defaultOpen
        extraQuery={org.warehouse?.ID ? { warehouse_id: org.warehouse.ID } : undefined}
        columns={["name", "base_uom_code", "hsn_sac_code", "price", "gst_rate", "opening_qty (goes into your current warehouse)", "opening_cost"]}
        sampleRows={[{ name: "Basmati Rice 5kg", base_uom_code: "PCS", hsn_sac_code: "1006", price: "650", gst_rate: "5", opening_qty: "40", opening_cost: "520" }]}
        onImported={refresh("products", "catalogue")}
      />

      <h2 style={{ margin: "8px 0 0" }}>{t("import.3OpeningBalances")}</h2>
      <section className={layout.panel}>
        <p className={ui.muted} style={{ marginTop: 0 }}>
          What each customer still owes you and what you still owe each supplier on the day you start. These become real entries in your accounts (against Opening Balance Equity), so ledgers, ageing and the dashboard are right from day one. A contact can only be given one opening balance, so re-running a file is safe. Import your contacts first.
        </p>
        <div className={ui.field} style={{ maxWidth: 260 }}>
          <label htmlFor="as-of">{t("import.balancesAsOf")}</label>
          <input id="as-of" type="date" className={ui.input} value={asOf} max={today()} onChange={(e) => setAsOf(e.target.value)} />
        </div>
      </section>
      <ImportPanel
        title={t("import.openingBalances")}
        path="/migration/opening-balances/import"
        mapColumns
        defaultOpen
        extraQuery={{ as_of: asOf }}
        columns={["party_name (must already exist)", "balance (amount, above zero)", "balance_type (RECEIVABLE they owe you / PAYABLE you owe them; optional for customers and suppliers)"]}
        sampleRows={[{ party_name: "Asha General Stores", balance: "12500.50", balance_type: "RECEIVABLE" }]}
        onImported={refresh("receivables-detailed", "dashboard", "parties")}
      />

      <h2 style={{ margin: "8px 0 0" }}>{t("import.4PastInvoicesHistory")}</h2>
      <section className={layout.panel}>
        <p className={ui.muted} style={{ margin: 0 }}>
          {t("import.keepYourOldInvoiceNumbers")}
        </p>
      </section>
      <ImportPanel
        title={t("import.pastSalesInvoices")}
        path="/migration/invoices/import"
        mapColumns
        defaultOpen
        extraQuery={{ kind: "SALE" }}
        columns={["party_name (must already exist)", "document_number", "document_date (day/month/year)", "total", "paid (optional)", "notes (optional)"]}
        sampleRows={[{ party_name: "Asha General Stores", document_number: "INV-0041", document_date: "25/12/2025", total: "1180", paid: "180", notes: "" }]}
        onImported={refresh("historical-invoices")}
      />
      <ImportPanel
        title={t("import.pastPurchaseBills")}
        path="/migration/invoices/import"
        mapColumns
        defaultOpen
        extraQuery={{ kind: "PURCHASE" }}
        columns={["party_name (must already exist)", "document_number", "document_date (day/month/year)", "total", "paid (optional)", "notes (optional)"]}
        sampleRows={[{ party_name: "Bulk Traders", document_number: "BILL-212", document_date: "02/01/2026", total: "5000", paid: "0", notes: "" }]}
        onImported={refresh("historical-invoices")}
      />

      <h2 style={{ margin: "8px 0 0" }}>{t("import.5CrmLeadsOptional")}</h2>
      <ImportPanel
        title={t("import.leadsAndDeals")}
        path="/crm/opportunities/import"
        mapColumns
        defaultOpen
        columns={["company_name", "contact_name", "contact_phone", "contact_email", "value", "source", "stage", "owner", "expected_close", "notes"]}
        sampleRows={[{ company_name: "Asha General Stores", contact_name: "Asha Verma", contact_phone: "9876543210", contact_email: "asha@example.com", value: "25000", source: "Website", stage: "New", owner: "", expected_close: "2026-12-31", notes: "Wants a quote" }]}
        onImported={refresh("crm")}
      />

      <HistoryRegister />
    </div>
  );
}

function HistoryRegister() {
  const { t } = useTranslation();
  const [kind, setKind] = useState<"" | "SALE" | "PURCHASE">("");
  const [q, setQ] = useState("");
  const list = useQuery({
    queryKey: ["historical-invoices", kind, q],
    queryFn: () => api.getListField<HistoricalInvoice>(`/migration/invoices?kind=${kind}&q=${encodeURIComponent(q)}`, "invoices"),
  });
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const all = list.data ?? [];
  const rows = unpaidOnly ? all.filter((r) => Number(r.due) > 0) : all;
  // Age each unpaid invoice from its own date, so "who still owes me for
  // which bill" is answerable from the imported history. This is a
  // reference view: the books' balances come from the opening balances.
  const now = Date.now();
  const ageDays = (d: string) => Math.max(0, Math.floor((now - new Date(d).getTime()) / 86400000));
  const buckets = [
    { label: "0–30 days", min: 0, max: 30 },
    { label: "31–60 days", min: 31, max: 60 },
    { label: "61–90 days", min: 61, max: 90 },
    { label: "Over 90 days", min: 91, max: Infinity },
  ].map((b) => ({
    ...b,
    sale: all.filter((r) => r.kind === "SALE" && ageDays(r.document_date) >= b.min && ageDays(r.document_date) <= b.max).reduce((t, r) => t + Number(r.due), 0),
    purchase: all.filter((r) => r.kind === "PURCHASE" && ageDays(r.document_date) >= b.min && ageDays(r.document_date) <= b.max).reduce((t, r) => t + Number(r.due), 0),
  }));
  const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <section className={layout.panel} aria-labelledby="register-heading">
      <h2 id="register-heading">{t("import.importedInvoiceHistory")}</h2>
      <div className={ui.toolbar} style={{ marginBottom: 12, flexWrap: "wrap" }}>
        <input className={ui.input} placeholder={t("import.searchByNumberOrName")} aria-label={t("import.searchImportedInvoices")} value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={ui.select} aria-label={t("import.kind")} value={kind} onChange={(e) => setKind(e.target.value as "" | "SALE" | "PURCHASE")}>
          <option value="">{t("import.salesAndPurchases")}</option>
          <option value="SALE">{t("import.salesOnly")}</option>
          <option value="PURCHASE">{t("import.purchasesOnly")}</option>
        </select>
        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input type="checkbox" checked={unpaidOnly} onChange={(e) => setUnpaidOnly(e.target.checked)} />
          {t("import.unpaidOnly")}
        </label>
      </div>
      {all.some((r) => Number(r.due) > 0) ? (
        <div className={ui.tableScroll} tabIndex={0} style={{ marginBottom: 12 }}>
          <table className={ui.table}>
            <caption className="srOnly">{t("import.unpaidImportedInvoicesByAge")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("import.ageOfInvoice")}</th>
                <th scope="col" className="num">{t("import.customersOweYou")}</th>
                <th scope="col" className="num">{t("import.youOweSuppliers")}</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.label}>
                  <td>{b.label}</td>
                  <td className="num">{fmt(b.sale)}</td>
                  <td className="num">{fmt(b.purchase)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {list.isPending ? (
        <div className={layout.skeleton} style={{ height: 96 }} aria-hidden="true" />
      ) : list.isError ? (
        <p className={layout.errorState} role="alert">
          {t("import.couldnTLoadTheHistory")}
        </p>
      ) : rows.length === 0 ? (
        <p className={layout.emptyState}>{t("import.nothingImportedYet")}</p>
      ) : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <caption className="srOnly">{t("import.invoicesImportedFromYourPrevious")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("import.date")}</th>
                <th scope="col">{t("import.number")}</th>
                <th scope="col">{t("import.type")}</th>
                <th scope="col">{t("import.name")}</th>
                <th scope="col" className="num">{t("import.total")}</th>
                <th scope="col" className="num">{t("import.due")}</th>
                <th scope="col" className="num">{t("import.ageDays")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.document_date}</td>
                  <td>{r.document_number}</td>
                  <td>{r.kind === "SALE" ? "Sale" : "Purchase"}</td>
                  <td>{r.party_name}</td>
                  <td className="num">{r.total}</td>
                  <td className="num">{r.due}</td>
                  <td className="num">{Number(r.due) > 0 ? ageDays(r.document_date) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
