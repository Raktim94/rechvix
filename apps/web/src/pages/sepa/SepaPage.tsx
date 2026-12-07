import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import i18n from "../../i18n";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import ui from "../../components/ui.module.css";
import { api, ApiError, apiUrl } from "../../lib/api-client";
import type { Party } from "../../lib/partyTypes";
import { useOrgContext } from "../../lib/useOrgContext";
import { withLegalEntity } from "../../lib/useReportTable";
import layout from "../DashboardPage.module.css";
import type { SalesDocument } from "../sales/types";

interface Settings { creditor_name: string; creditor_id: string; iban: string; bic?: string; configured: boolean }
interface Mandate { id: string; party_id: string; customer: string; mandate_ref: string; signed_on: string; iban_last4: string; account_holder: string; status: string }
interface Batch { id: string; msg_id: string; collection_date: string; total: string; count: number; status: string }
interface Coll { id: string; invoice: string; customer: string; amount: string; end_to_end_id: string; sequence_type: string; status: string; reason?: string }

function nextBusinessDay(days: number) {
  const d = new Date();
  let n = 0;
  while (n < days) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) n++; }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function err(e: unknown, fb: string) { return e instanceof ApiError ? e.message : fb; }

function SettingsPanel({ leId }: { leId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["sepa", "settings", leId], queryFn: () => api.get<Settings>(`/sepa/settings?legal_entity_id=${leId}`) });
  const [f, setF] = useState<Settings | null>(null);
  const v = f ?? q.data;
  const save = useMutation({ mutationFn: () => api.put(`/sepa/settings?legal_entity_id=${leId}`, v), onSuccess: () => { setF(null); void qc.invalidateQueries({ queryKey: ["sepa"] }); } });
  if (!v) return null;
  return (
    <section className={layout.panel} aria-labelledby="sepa-cred">
      <h2 id="sepa-cred">{t("sepa.yourCreditorDetails")}</h2>
      <p className={ui.muted}>{t("sepa.yourBankGivesYouA")}</p>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className={ui.formGrid}>
          <div className={ui.field}><label htmlFor="sp-name">{t("sepa.nameOnTheCollection")}</label><input id="sp-name" className={ui.input} value={v.creditor_name} onChange={(e) => setF({ ...v, creditor_name: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="sp-cid">{t("sepa.creditorIdentifier")}</label><input id="sp-cid" className={ui.input} placeholder={t("sepa.es12zzz12345678")} value={v.creditor_id} onChange={(e) => setF({ ...v, creditor_id: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="sp-iban">{t("sepa.yourIban")}</label><input id="sp-iban" className={ui.input} value={v.iban} onChange={(e) => setF({ ...v, iban: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="sp-bic">{t("sepa.yourBicOptional")}</label><input id="sp-bic" className={ui.input} value={v.bic ?? ""} onChange={(e) => setF({ ...v, bic: e.target.value })} /></div>
        </div>
        <div className={ui.formActions} style={{ justifyContent: "flex-start" }}><button type="submit" className={ui.btnPrimary} disabled={save.isPending}>{t("sepa.save")}</button>{save.isSuccess ? <span role="status">{t("sepa.saved")}</span> : null}</div>
        {save.isError ? <p role="alert">{err(save.error, i18n.t("msgs.sepaPage.couldNotSave"))}</p> : null}
      </form>
    </section>
  );
}

function Mandates({ customers }: { customers: Party[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["sepa", "mandates"], queryFn: () => api.getListField<Mandate>("/sepa/mandates", "mandates") });
  const [f, setF] = useState({ party_id: "", mandate_ref: "", signed_on: new Date().toISOString().slice(0, 10), iban: "", bic: "", account_holder: "" });
  const create = useMutation({ mutationFn: () => api.post("/sepa/mandates", f), onSuccess: () => { setF({ ...f, mandate_ref: "", iban: "", bic: "", account_holder: "" }); void qc.invalidateQueries({ queryKey: ["sepa", "mandates"] }); } });
  const revoke = useMutation({ mutationFn: (id: string) => api.post(`/sepa/mandates/${id}/revoke`), onSuccess: () => void qc.invalidateQueries({ queryKey: ["sepa", "mandates"] }) });
  return (
    <section className={layout.panel} aria-labelledby="sepa-mand">
      <h2 id="sepa-mand">{t("sepa.customerMandates")}</h2>
      <p className={ui.muted}>{t("sepa.onlyRecordAMandateThe")}</p>
      <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <div className={ui.formGrid}>
          <div className={ui.field}>
            <label htmlFor="m-cust">{t("sepa.customer")}</label>
            <select id="m-cust" className={ui.input} value={f.party_id} onChange={(e) => setF({ ...f, party_id: e.target.value })}>
              <option value="">{t("sepa.choose")}</option>{customers.map((c) => <option key={c.ID} value={c.ID}>{c.LegalName}</option>)}
            </select>
          </div>
          <div className={ui.field}><label htmlFor="m-holder">{t("sepa.accountHolder")}</label><input id="m-holder" className={ui.input} value={f.account_holder} onChange={(e) => setF({ ...f, account_holder: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="m-iban">{t("sepa.customerIban")}</label><input id="m-iban" className={ui.input} autoComplete="off" value={f.iban} onChange={(e) => setF({ ...f, iban: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="m-bic">{t("sepa.bicOptional")}</label><input id="m-bic" className={ui.input} value={f.bic} onChange={(e) => setF({ ...f, bic: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="m-signed">{t("sepa.signedOn")}</label><input id="m-signed" type="date" className={ui.input} value={f.signed_on} onChange={(e) => setF({ ...f, signed_on: e.target.value })} /></div>
          <div className={ui.field}><label htmlFor="m-ref">{t("sepa.mandateReferenceOptional")}</label><input id="m-ref" className={ui.input} maxLength={35} value={f.mandate_ref} onChange={(e) => setF({ ...f, mandate_ref: e.target.value })} /></div>
        </div>
        <div className={ui.formActions} style={{ justifyContent: "flex-start" }}><button type="submit" className={ui.btnPrimary} disabled={!f.party_id || !f.iban || !f.account_holder || create.isPending}>{t("sepa.addMandate")}</button></div>
        {create.isError ? <p role="alert">{err(create.error, i18n.t("msgs.sepaPage.couldNotAddTheMandate"))}</p> : null}
      </form>
      {list.data && list.data.length > 0 ? (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <caption className="srOnly">{t("sepa.directDebitMandates")}</caption>
            <thead><tr><th scope="col">{t("sepa.customer")}</th><th scope="col">{t("sepa.reference")}</th><th scope="col">{t("sepa.iban")}</th><th scope="col">{t("sepa.signed")}</th><th scope="col">{t("sepa.status")}</th><th scope="col"><span className="srOnly">{t("sepa.actions")}</span></th></tr></thead>
            <tbody>{list.data.map((m) => <tr key={m.id}><td>{m.customer}</td><td>{m.mandate_ref}</td><td>…{m.iban_last4}</td><td>{m.signed_on}</td><td>{m.status.toLowerCase()}</td><td>{m.status === "ACTIVE" ? <button type="button" className={ui.btnGhost} onClick={() => revoke.mutate(m.id)}>{t("sepa.revoke")}</button> : null}</td></tr>)}</tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function BatchDetail({ batch }: { batch: Batch }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const cols = useQuery({ queryKey: ["sepa", "collections", batch.id], queryFn: () => api.getListField<Coll>(`/sepa/batches/${batch.id}/collections`, "collections") });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["sepa"] });
  const sent = useMutation({ mutationFn: () => api.post(`/sepa/batches/${batch.id}/sent`), onSuccess: refresh });
  const discard = useMutation({ mutationFn: () => api.delete(`/sepa/batches/${batch.id}`), onSuccess: refresh });
  const result = useMutation({ mutationFn: (v: { id: string; collected: boolean }) => api.post(`/sepa/collections/${v.id}/result`, { collected: v.collected, reason: v.collected ? "" : "Rejected by the bank" }), onSuccess: refresh });
  const e = [sent, discard, result].find((m) => m.isError)?.error;
  return (
    <div style={{ marginTop: 12 }}>
      <div className={ui.formActions} style={{ justifyContent: "flex-start", flexWrap: "wrap", gap: 8 }}>
        <a className={ui.btnPrimary} href={apiUrl(`/sepa/batches/${batch.id}/file.xml`)}>{t("sepa.downloadTheFileForYour")}</a>
        {batch.status === "DRAFT" ? <button type="button" className={ui.btnSecondary} disabled={sent.isPending} onClick={() => sent.mutate()}>{t("sepa.iSentItToThe")}</button> : null}
        {batch.status === "DRAFT" ? <button type="button" className={ui.btnGhost} onClick={() => discard.mutate()}>{t("sepa.discard")}</button> : null}
      </div>
      {e ? <p role="alert">{err(e, i18n.t("msgs.sepaPage.somethingWentWrong"))}</p> : null}
      <div className={ui.tableScroll} tabIndex={0}>
        <table className={ui.table}>
          <caption className="srOnly">{t("sepa.collectionsInThisBatch")}</caption>
          <thead><tr><th scope="col">{t("sepa.invoice")}</th><th scope="col">{t("sepa.customer")}</th><th scope="col">{t("sepa.amount")}</th><th scope="col">{t("sepa.type")}</th><th scope="col">{t("sepa.status")}</th><th scope="col"><span className="srOnly">{t("sepa.result")}</span></th></tr></thead>
          <tbody>{(cols.data ?? []).map((c) => (
            <tr key={c.id}><td>{c.invoice}</td><td>{c.customer}</td><td>{c.amount}</td><td>{c.sequence_type}</td><td>{c.status.toLowerCase()}{c.reason ? ` · ${c.reason}` : ""}</td>
              <td>{batch.status === "SENT" && c.status === "PENDING" ? <><button type="button" className={ui.btnGhost} onClick={() => result.mutate({ id: c.id, collected: true })}>{t("sepa.collected")}</button> <button type="button" className={ui.btnGhost} onClick={() => result.mutate({ id: c.id, collected: false })}>{t("sepa.rejected")}</button></> : null}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

function Batches({ leId }: { leId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const org = useOrgContext();
  const docs = useQuery({ queryKey: ["sales-documents", leId], queryFn: () => api.getListField<SalesDocument>(withLegalEntity("/sales/documents", leId), "documents") });
  const batches = useQuery({ queryKey: ["sepa", "batches"], queryFn: () => api.getListField<Batch>("/sepa/batches", "batches") });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [date, setDate] = useState(nextBusinessDay(3));
  const [open, setOpen] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<Batch>("/sepa/batches", { legal_entity_id: leId, collection_date: date, document_ids: [...picked] }),
    onSuccess: (b) => { setPicked(new Set()); setOpen(b.id); void qc.invalidateQueries({ queryKey: ["sepa"] }); },
  });
  const invoices = (docs.data ?? []).filter((d) => d.Status === "FINALIZED" && (d.DocumentType === "TAX_INVOICE" || d.DocumentType === "POS_INVOICE") && d.CurrencyCode === "EUR");
  void org;
  return (
    <section className={layout.panel} aria-labelledby="sepa-batches">
      <h2 id="sepa-batches">{t("sepa.collectByDirectDebit")}</h2>
      <p className={ui.muted}>{t("sepa.chooseEuroInvoicesWhoseCustomers")}</p>
      <div className={ui.tableScroll} tabIndex={0} style={{ maxHeight: 260, overflowY: "auto" }}>
        <table className={ui.table}>
          <caption className="srOnly">{t("sepa.invoicesToCollect")}</caption>
          <thead><tr><th scope="col"><span className="srOnly">{t("sepa.select")}</span></th><th scope="col">{t("sepa.invoice")}</th><th scope="col">{t("sepa.date")}</th><th scope="col">{t("sepa.total")}</th></tr></thead>
          <tbody>{invoices.map((d) => (
            <tr key={d.ID}><td><input type="checkbox" aria-label={`Collect ${d.DocumentNumber}`} checked={picked.has(d.ID)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(d.ID); else n.delete(d.ID); setPicked(n); }} /></td><td>{d.DocumentNumber}</td><td>{new Date(d.IssueDate).toLocaleDateString()}</td><td>{d.GrandTotalAmount?.amount ?? ""}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className={ui.formGrid}>
        <div className={ui.field}><label htmlFor="sp-date">{t("sepa.collectionDate")}</label><input id="sp-date" type="date" className={ui.input} min={nextBusinessDay(2)} value={date} onChange={(e) => setDate(e.target.value)} /></div>
      </div>
      <div className={ui.formActions} style={{ justifyContent: "flex-start" }}><button type="button" className={ui.btnPrimary} disabled={picked.size === 0 || create.isPending} onClick={() => create.mutate()}>Create the collection file ({picked.size})</button></div>
      {create.isError ? <p role="alert">{err(create.error, i18n.t("msgs.sepaPage.couldNotCreateTheFile"))}</p> : null}
      {(batches.data ?? []).map((b) => (
        <div key={b.id} style={{ marginTop: 16, borderTop: "1px solid var(--color-border, #ddd)", paddingTop: 12 }}>
          <button type="button" className={ui.btnGhost} aria-expanded={open === b.id} onClick={() => setOpen(open === b.id ? null : b.id)}><strong>{b.msg_id}</strong></button>
          <span className={ui.muted}> · collect on {b.collection_date} · {b.count} invoice{b.count === 1 ? "" : "s"} · {b.total} EUR · {b.status === "DRAFT" ? "not sent yet" : "sent to the bank"}</span>
          {open === b.id ? <BatchDetail batch={b} /> : null}
        </div>
      ))}
    </section>
  );
}

export function SepaPage() {
  const { t } = useTranslation();
  const org = useOrgContext();
  const customers = useQuery({ queryKey: ["parties"], queryFn: () => api.getListField<Party>("/contacts/parties", "parties") });
  const le = org.legalEntity;
  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("sepa.directDebitSepa")}</h1>
          <p className={layout.subtitle}>{t("sepa.collectEuroInvoicesFromCustomers")}</p>
        </div>
      </div>
      {le ? (
        <>
          <SettingsPanel leId={le.ID} />
          <Mandates customers={(customers.data ?? []).filter((c) => c.PartyType !== "SUPPLIER")} />
          <Batches leId={le.ID} />
        </>
      ) : null}
    </div>
  );
}
