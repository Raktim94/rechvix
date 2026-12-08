import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import modal from "../../components/Modal.module.css";
import ui from "../../components/ui.module.css";
import { LOSS_REASONS } from "./crm";

export function LossDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: (reason: string, detail: string) => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState(LOSS_REASONS[0] ?? "Other");
  const [detail, setDetail] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className={modal.overlay} onClick={onCancel}>
      <div className={modal.dialog} role="dialog" aria-modal="true" aria-label={t("lossReason.whyWasThisLeadLost")} onClick={(e) => e.stopPropagation()}>
        <div className={modal.header}>
          <h2>{t("lossReason.whyWasThisLost")}</h2>
          <button type="button" className={modal.closeButton} aria-label={t("lossReason.close")} onClick={onCancel}>
            ×
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm(reason, detail.trim());
          }}
        >
          <div className={modal.body}>
            <div className={ui.field}>
              <label htmlFor="loss-reason">{t("lossReason.reason")}</label>
              <select id="loss-reason" className={ui.select} autoFocus value={reason} onChange={(e) => setReason(e.target.value)}>
                {LOSS_REASONS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </div>
            <div className={ui.field}>
              <label htmlFor="loss-detail">{t("lossReason.anythingToAddOptional")}</label>
              <input id="loss-detail" className={ui.input} value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={300} />
            </div>
          </div>
          <div className={modal.footer}>
            <button type="button" className={ui.btnSecondary} onClick={onCancel}>
              {t("lossReason.cancel")}
            </button>
            <button type="submit" className={ui.btnPrimary}>
              {t("lossReason.markAsLost")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
