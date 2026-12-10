import { useMutation, useQuery } from "@tanstack/react-query";
import i18n from "../../i18n";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { EInvoiceCard } from "../../components/EInvoiceCard";
import { EwayBillCard } from "../../components/EwayBillCard";
import { WhatsAppIcon } from "../../components/icons";
import { PaymentPanel } from "../../components/PaymentPanel";
import { SalesAttachments } from "./SalesAttachments";
import { PrintTemplateMenu } from "../../components/PrintTemplateMenu";
import { PaymentLinksPanel } from "../../components/OnlinePayPanels";
import { SignatureRequestPanel } from "../../components/SignatureRequestPanel";
import { DocumentStatusPicker } from "../../components/DocumentStatuses";
import { RepeatInvoiceForm } from "../../components/RecurringPanel";
import { InvoicePaper } from "../../components/InvoicePaper";
import { EmailDocumentPanel } from "../../components/EmailDocumentPanel";
import { ShareLinksPanel } from "../../components/ShareLinksPanel";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { formatMoney } from "../../lib/money";
import type { Party } from "../../lib/partyTypes";
import { useOrgContext } from "../../lib/useOrgContext";
import { useShareSalesDocumentOnWhatsApp, useShareSalesDocumentPdf } from "../../lib/whatsapp";
import layout from "../DashboardPage.module.css";
import { CancelDocumentModal } from "./CancelDocumentModal";
import { CreateReturnModal } from "./CreateReturnModal";
import styles from "./SalesDetailPage.module.css";
import { CONVERTIBLE_TARGETS, DOCUMENT_TYPE_LABELS, EWB_ELIGIBLE_TYPES, PAYABLE_TYPES, PAYMENT_LABELS, PAYMENT_TONES, paymentState, type SalesDocument, type SalesDocumentLine } from "./types";

export function SalesDetailPage({ id }: { id: string }) {
  const { t } = useTranslation();
  const org = useOrgContext();
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const navigate = useNavigate();
  const doc = useQuery({
    queryKey: ["sales-document", id],
    queryFn: () => api.get<{ document: SalesDocument; lines: SalesDocumentLine[]; line_names?: Record<string, string> }>(`/sales/documents/${id}`),
  });

  // Same query (and cache entry) PaymentPanel uses, so the header action can
  // hide itself once the invoice is paid in full.
  const receipts = useQuery({
    queryKey: ["sales-doc-receipts", id],
    queryFn: () => api.getListField<{ Amount: { amount: string } }>(`/accounting/sales-documents/${id}/receipts`, "receipts"),
    enabled: doc.data?.document.Status === "FINALIZED",
  });
  const paidInFull = (() => {
    const total = Number(doc.data?.document.GrandTotalAmount?.amount ?? "0");
    const paid = (receipts.data ?? []).reduce((sum, r) => sum + Number(r.Amount.amount), 0);
    return total > 0 && paid >= total;
  })();

  // Converts this FINALIZED document into a new DRAFT of targetType via
  // the generic sales.Service.ConvertDocument (POST .../convert, no
  // line_quantities = every line copied at full quantity) — the
  // quotation -> sales order -> invoice path the backend has always
  // supported but nothing in the UI ever exposed (previously the only
  // caller was CreateReturnModal's return/credit-note flow). Lands on
  // the new draft's own detail page, which itself offers "Continue
  // billing" to edit/add lines before finalizing it.
  const convert = useMutation({
    mutationFn: (targetType: string) => api.post<SalesDocument>(`/sales/documents/${id}/convert`, { target_type: targetType }),
    onSuccess: (target) => void navigate({ to: "/sales/$id", params: { id: target.ID } }),
  });

  const customer = useQuery({
    queryKey: ["party", doc.data?.document.CustomerPartyID],
    queryFn: () => api.get<Party>(`/contacts/parties/${doc.data?.document.CustomerPartyID}`),
    enabled: !!doc.data?.document.CustomerPartyID,
  });

  // Creates a signed, expiring, revocable share link (internal/modules/
  // notifications, Stage 9) on demand, then opens wa.me with a message
  // that carries a real link to GET /share/{token}/pdf — the customer
  // opens it and sees the actual invoice, no app or login needed on
  // their end, no PDF attach-by-hand required on this end (unlike a
  // plain wa.me text-only message, which is all this button used to
  // send). Created fresh per click rather than reused/cached: each link
  // is independently revocable from this same click without needing a
  // "manage this document's share links" UI, and the 7-day-ish TTL
  // notifications/app.Service.CreateShareLink sets is generous enough
  // that click-to-share doesn't need its own expiry picker.
  const shareViaWhatsApp = useShareSalesDocumentOnWhatsApp();
  // "Share PDF" is the normal-sharing counterpart to the WhatsApp link
  // button above: it hands the real PDF file to the OS/browser share
  // sheet (see useShareSalesDocumentPdf's doc comment) so the user can
  // pick WhatsApp — or anything else — and send the actual file, not
  // just a link to it.
  const sharePdf = useShareSalesDocumentPdf();

  if (doc.isPending) {
    return (
      <div className={layout.page}>
        <div className={layout.skeleton} style={{ height: 320 }} aria-hidden="true" />
      </div>
    );
  }

  if (doc.isError) {
    return (
      <div className={layout.page}>
        <p className={layout.errorState} role="alert">
          {t("salesDetail.couldnTLoadThisSale")}
        </p>
      </div>
    );
  }

  const { document } = doc.data;
  // e-Way Bill, e-Invoice and the GST place of supply are Indian regimes; other countries do not use them.
  const isIndia = (org.legalEntities?.find((le) => le.ID === document.LegalEntityID)?.CountryCode ?? "IN") === "IN";
  // Go marshals a nil slice as JSON null, not [] — defensive even though
  // a finalized document always has >=1 line in practice (see
  // apps/web/src/lib/api-client.ts's getListField doc comment).
  const lines = doc.data.lines ?? [];
  const hasSideCard = isIndia && document.Status === "FINALIZED" && (EWB_ELIGIBLE_TYPES.has(document.DocumentType) || document.DocumentType === "TAX_INVOICE");

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{document.DocumentNumber || i18n.t("msgs.salesDetailPage.draftSale")}</h1>
          <p className={layout.subtitle}>{DOCUMENT_TYPE_LABELS[document.DocumentType]}</p>
          {(() => {
            // Paid / unpaid and what is still owed, up where the invoice number is, so nobody has to scroll to learn it.
            // Paid so far comes from the receipts list, the same data the payment panel refreshes, so the badge changes the moment a payment is recorded.
            if (!receipts.data || !document.GrandTotalAmount) return null;
            const paid = receipts.data.reduce((sum, r) => sum + Number(r.Amount.amount), 0);
            const state = paymentState({ ...document, PaidAmount: String(paid) });
            if (!state) return null;
            const owed = Math.max(0, Number(document.GrandTotalAmount.amount) - paid);
            return (
              <p className={layout.subtitle} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span className={ui.badge} data-tone={PAYMENT_TONES[state]}>{PAYMENT_LABELS[state]}</span>
                {state !== "PAID" ? <span>Balance due {formatMoney({ amount: owed.toFixed(2), currency: document.GrandTotalAmount.currency })}</span> : null}
              </p>
            );
          })()}
        </div>
        {document.Status === "DRAFT" ? (
          <Link to="/sales/new" search={{ resume: document.ID }} className={ui.btnPrimary}>
            {t("salesDetail.continueBilling")}
          </Link>
        ) : (
          <div className={styles.headerActions}>
            {/* Collecting payment is the most common next step after a sale, so it
                leads the action row instead of sitting at the bottom of the page. */}
            {document.Status === "FINALIZED" && PAYABLE_TYPES.has(document.DocumentType) && !paidInFull ? (
              <button
                type="button"
                className={ui.btnPrimary}
                onClick={() => {
                  const doc = window.document;
                  doc.getElementById("payment")?.scrollIntoView({ block: "center" });
                  doc.getElementById("record-payment-RECEIVE")?.click();
                }}
              >
                {t("salesDetail.recordPayment")}
              </button>
            ) : null}
            <PrintTemplateMenu documentId={document.ID} />
            {document.Status === "FINALIZED"
              ? (CONVERTIBLE_TARGETS[document.DocumentType] ?? []).map((target) => (
                  <button
                    key={target}
                    type="button"
                    className={ui.btnSecondary}
                    disabled={convert.isPending}
                    onClick={() => convert.mutate(target)}
                  >
                    {convert.isPending ? "Converting…" : `Convert to ${DOCUMENT_TYPE_LABELS[target].toLowerCase()}`}
                  </button>
                ))
              : null}
            {document.Status === "FINALIZED" && PAYABLE_TYPES.has(document.DocumentType) ? (
              <button type="button" className={ui.btnSecondary} onClick={() => setReturnModalOpen(true)}>
                {t("salesDetail.returnCreditNote")}
              </button>
            ) : null}
            {document.Status === "FINALIZED" ? (
              <button type="button" className={ui.btnSecondary} onClick={() => setCancelModalOpen(true)}>
                {t("salesDetail.cancelInvoice")}
              </button>
            ) : null}
            {(() => {
              const canShare = !!customer.data?.Phone;
              return (
                <button
                  type="button"
                  className={ui.btnSecondary}
                  disabled={!canShare || shareViaWhatsApp.isPending}
                  title={canShare ? undefined : i18n.t("msgs.salesDetailPage.addAPhoneNumberFor")}
                  onClick={() =>
                    customer.data?.Phone &&
                    shareViaWhatsApp.mutate({
                      documentId: document.ID,
                      phone: customer.data.Phone,
                      message: `Hi ${customer.data.LegalName}, your ${DOCUMENT_TYPE_LABELS[document.DocumentType].toLowerCase()} ${document.DocumentNumber} for ${document.GrandTotalAmount ? formatMoney(document.GrandTotalAmount) : "—"} is ready. Thank you for your business!`,
                    })
                  }
                >
                  {shareViaWhatsApp.isPending ? (
                    "Preparing…"
                  ) : (
                    <>
                      <WhatsAppIcon /> Share via WhatsApp
                    </>
                  )}
                </button>
              );
            })()}
            <button
              type="button"
              className={ui.btnSecondary}
              disabled={sharePdf.isPending}
              title={t("salesDetail.shareTheActualPdfFile")}
              onClick={() => sharePdf.mutate({ documentId: document.ID, documentNumber: document.DocumentNumber })}
            >
              {sharePdf.isPending ? "Preparing…" : i18n.t("msgs.salesDetailPage.sharePdf")}
            </button>
          </div>
        )}
      </div>
      {shareViaWhatsApp.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)" }}>
          {shareViaWhatsApp.error instanceof ApiError ? shareViaWhatsApp.error.message : i18n.t("msgs.salesDetailPage.couldNotCreateAShare")}
        </p>
      ) : null}
      {sharePdf.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)" }}>
          {t("salesDetail.couldNotShareThePdf")}
        </p>
      ) : null}
      {convert.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)" }}>
          {convert.error instanceof ApiError ? convert.error.message : i18n.t("msgs.salesDetailPage.couldNotConvertThisDocument")}
        </p>
      ) : null}
      <div className={hasSideCard ? styles.grid : undefined} style={hasSideCard ? undefined : { maxWidth: 960 }}>
        {document.Status === "DRAFT" ? (
          <div className={layout.panel}>
            <div className={styles.metaRow}>
              <span>
                <Trans i18nKey="tail.customerLabel" values={{ name: customer.data?.LegalName ?? "—" }} components={{ b: <strong /> }} />
              </span>
              <span>
                <Trans i18nKey="tail.issueDateLabel" values={{ date: new Date(document.IssueDate).toLocaleDateString() }} components={{ b: <strong /> }} />
              </span>
            </div>
            {lines.length === 0 ? (
              <p className={layout.emptyState}>{t("salesDetail.noItemsOnThisDocument")}</p>
            ) : (
              <div className={ui.tableScroll} tabIndex={0}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">{t("salesDetail.item")}</th>
                      <th scope="col">{isIndia ? "HSN/SAC" : t("tax.category")}</th>
                      <th scope="col">{t("salesDetail.qty")}</th>
                      <th scope="col">{t("salesDetail.rate")}</th>
                      <th scope="col">{t("salesDetail.total")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.ID}>
                        <td className="num">{l.LineNumber}</td>
                        <td>{doc.data?.line_names?.[l.ProductVariantID] ?? <span className={ui.muted}>Item {l.LineNumber}</span>}</td>
                        <td>{l.HSNSACCode}</td>
                        <td className="num">{l.Quantity}</td>
                        <td className="num">{formatMoney(l.UnitPrice)}</td>
                        <td className="num">{formatMoney(l.LineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className={layout.subtitle}>{t("salesDetail.totalsAndTaxAreWorked")}</p>
          </div>
        ) : (
          <InvoicePaper documentId={document.ID} company={org.legalEntities?.find((le) => le.ID === document.LegalEntityID)} stamp={document.Status === "CANCELLED" ? "Cancelled" : undefined} />
        )}

        <SalesAttachments documentId={document.ID} />

        {isIndia && document.Status === "FINALIZED" && EWB_ELIGIBLE_TYPES.has(document.DocumentType) ? (
          <EwayBillCard documentId={document.ID} />
        ) : null}
        {isIndia && document.Status === "FINALIZED" && document.DocumentType === "TAX_INVOICE" ? (
          <EInvoiceCard documentId={document.ID} />
        ) : null}
      </div>

      {document.Status === "FINALIZED" && PAYABLE_TYPES.has(document.DocumentType) ? (
        <div id="payment" style={{ scrollMarginTop: 80 }}>
          <PaymentPanel documentId={document.ID} partyId={document.CustomerPartyID} grandTotal={document.GrandTotalAmount} direction="RECEIVE" />
        </div>
      ) : null}

      <DocumentStatusPicker documentId={document.ID} />
      {(
        <details className={styles.moreActions}>
          <summary>{t("salesDetail.moreWays")}</summary>
          <div className={styles.moreActionsBody}>
            {document.Status === "FINALIZED" && (document.DocumentType === "TAX_INVOICE" || document.DocumentType === "POS_INVOICE" || document.DocumentType === "DEBIT_NOTE") ? <PaymentLinksPanel documentId={document.ID} outstanding /> : null}
            {document.Status === "FINALIZED" ? <SignatureRequestPanel documentId={document.ID} /> : null}
            {document.Status === "FINALIZED" && document.DocumentType === "TAX_INVOICE" ? <RepeatInvoiceForm documentId={document.ID} /> : null}
            {document.Status !== "DRAFT" ? <EmailDocumentPanel documentType="sales_document" documentId={document.ID} subject={`${document.DocumentNumber}`} /> : null}
            {document.Status !== "DRAFT" ? <ShareLinksPanel documentType="sales_document" documentId={document.ID} /> : null}

          </div>
        </details>
      )}

      <CreateReturnModal open={returnModalOpen} onOpenChange={setReturnModalOpen} document={document} lines={lines} />
      <CancelDocumentModal open={cancelModalOpen} onOpenChange={setCancelModalOpen} document={document} />
    </div>
  );
}
