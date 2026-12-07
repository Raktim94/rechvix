import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import i18n from "../../i18n";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import ui from "../../components/ui.module.css";
import { api, ApiError, apiUrl } from "../../lib/api-client";
import layout from "../DashboardPage.module.css";

interface Doc { id: string; number: string; type: string; date: string; total: string; currency: string; outstanding?: string }
interface Portal { customer: string; shop: string; documents: Doc[]; can_pay: boolean }

const TYPE: Record<string, string> = { QUOTATION: "Quotation", PROFORMA_INVOICE: "Proforma invoice", SALES_ORDER: "Order", DELIVERY_CHALLAN: "Delivery note", TAX_INVOICE: "Invoice", POS_INVOICE: "Receipt", CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note" };
const SIGNABLE = new Set(["QUOTATION", "PROFORMA_INVOICE", "SALES_ORDER", "DELIVERY_CHALLAN"]);

function SignIn({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const ask = useMutation({ mutationFn: () => api.post<{ status: string }>(`/shop/${slug}/portal/request-link`, { email }) });
  const expired = new URLSearchParams(window.location.search).get("expired");
  return (
    <main className={layout.page} style={{ maxWidth: 560, margin: "0 auto" }}>
      <h1>{t("portal.yourClientArea")}</h1>
      {expired ? <p role="alert">{t("portal.thatLinkHasExpiredOr")}</p> : null}
      <p>{t("portal.enterTheEmailAddressWe")}</p>
      <form onSubmit={(e) => { e.preventDefault(); ask.mutate(); }}>
        <div className={ui.field}><label htmlFor="p-email">{t("portal.email")}</label><input id="p-email" type="email" className={ui.input} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className={ui.formActions} style={{ justifyContent: "flex-start" }}><button type="submit" className={ui.btnPrimary} disabled={!email.includes("@") || ask.isPending}>{t("portal.emailMeALink")}</button></div>
        {ask.isSuccess ? <p role="status">{ask.data.status}</p> : null}
        {ask.isError ? <p role="alert">{ask.error instanceof ApiError ? ask.error.message : i18n.t("msgs.portalPage.couldNotSendTheLink")}</p> : null}
      </form>
      <p><a href={`/shop/${slug}`}>{t("portal.backToTheShop")}</a></p>
    </main>
  );
}

/** The signed-in customer's documents, with the ways to act on them: open, pay, sign. */
export function PortalPage({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["portal", slug], queryFn: () => api.get<Portal>(`/shop/${slug}/portal`), retry: false });
  const go = useMutation({
    mutationFn: (v: { id: string; action: "pay-card" | "pay-paypal" | "sign" }) =>
      v.action === "sign" ? api.post<{ url: string }>(`/shop/${slug}/portal/documents/${v.id}/sign`) : api.post<{ url: string }>(`/shop/${slug}/portal/documents/${v.id}/pay`, { provider: v.action === "pay-card" ? "STRIPE" : "PAYPAL" }),
    onSuccess: (r) => { window.location.assign(r.url); },
  });
  const signout = useMutation({ mutationFn: () => api.post(`/shop/${slug}/portal/signout`), onSuccess: () => void qc.invalidateQueries({ queryKey: ["portal", slug] }) });
  if (q.isPending) return <main className={layout.page}><p>{t("portal.loading")}</p></main>;
  if (q.isError || !q.data) return <SignIn slug={slug} />;
  const p = q.data;
  return (
    <main className={layout.page} style={{ maxWidth: 1000, margin: "0 auto" }}>
      <h1>{p.shop}</h1>
      <p>{t("portal.signedInAs")} <strong>{p.customer}</strong>. <button type="button" className={ui.btnGhost} onClick={() => signout.mutate()}>{t("portal.signOut")}</button> · <a href={`/shop/${slug}`}>{t("portal.shop")}</a></p>
      {p.documents.length === 0 ? <p className={layout.emptyState}>{t("portal.youHaveNoDocumentsYet")}</p> : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <caption className="srOnly">{t("portal.yourDocuments")}</caption>
            <thead><tr><th scope="col">{t("portal.document")}</th><th scope="col">{t("portal.date")}</th><th scope="col">{t("portal.total")}</th><th scope="col">{t("portal.toPay")}</th><th scope="col"><span className="srOnly">{t("portal.actions")}</span></th></tr></thead>
            <tbody>
              {p.documents.map((d) => (
                <tr key={d.id}>
                  <td>{TYPE[d.type] ?? d.type} {d.number}</td><td>{d.date}</td><td>{d.total} {d.currency}</td><td>{d.outstanding ? `${d.outstanding} ${d.currency}` : ""}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <a className={ui.btnGhost} href={apiUrl(`/shop/${slug}/portal/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{t("portal.open")}<span className="srOnly"> {d.number} (opens in a new tab)</span></a>
                    {d.outstanding && p.can_pay ? <> <button type="button" className={ui.btnSecondary} disabled={go.isPending} onClick={() => go.mutate({ id: d.id, action: "pay-card" })}>{t("portal.payByCard")}</button> <button type="button" className={ui.btnSecondary} disabled={go.isPending} onClick={() => go.mutate({ id: d.id, action: "pay-paypal" })}>{t("portal.paypal")}</button></> : null}
                    {SIGNABLE.has(d.type) ? <> <button type="button" className={ui.btnSecondary} disabled={go.isPending} onClick={() => go.mutate({ id: d.id, action: "sign" })}>{t("portal.sign")}</button></> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {go.isError ? <p role="alert">{go.error instanceof ApiError ? go.error.message : i18n.t("msgs.portalPage.couldNotDoThat")}</p> : null}
    </main>
  );
}
