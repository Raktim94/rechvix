import { PaperclipIcon } from "../../components/icons";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import ui from "../../components/ui.module.css";
import { api, apiUrl, ApiError } from "../../lib/api-client";
import { MAX_ATTACHMENT_BYTES, ALLOWED_TYPES, readFileAsBase64 } from "../expenses/attachmentRules";

interface Attachment {
  id: string;
  filename: string;
  content_type: string;
  file_size_bytes: number;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Photos and PDFs kept with a sales document: a signed delivery challan, the customer's purchase order, a photo of the goods. */
export function SalesAttachments({ documentId }: { documentId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const key = ["sales-attachments", documentId];

  const attachments = useQuery({
    queryKey: key,
    queryFn: () => api.getListField<Attachment>(`/sales/documents/${documentId}/attachments`, "attachments"),
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const data_base64 = await readFileAsBase64(file);
      return api.post(`/sales/documents/${documentId}/attachments`, { filename: file.name, content_type: file.type, data_base64 });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
    onError: (err) => setError(err instanceof ApiError ? err.message : t("salesAttachments.couldNotUpload")),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/sales/attachments/${id}`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
  });

  function handleFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) return setError(t("salesAttachments.tooLarge"));
    if (!ALLOWED_TYPES.has(file.type)) return setError(t("salesAttachments.wrongType"));
    upload.mutate(file);
  }

  const list = attachments.data ?? [];
  return (
    <section aria-label={t("salesAttachments.title")} style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start", margin: "16px 0" }}>
      <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 6 }}>
        <PaperclipIcon width={16} height={16} /> {t("salesAttachments.title")}
      </h3>
      {attachments.isPending ? (
        <span className={ui.muted}>{t("salesAttachments.loading")}</span>
      ) : list.length === 0 ? (
        <span className={ui.muted}>{t("salesAttachments.none")}</span>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {list.map((a) => (
            <li key={a.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <a href={apiUrl(`/sales/attachments/${a.id}`)} target="_blank" rel="noopener noreferrer">{a.filename}</a>
              <span className={ui.muted}>({formatBytes(a.file_size_bytes)})</span>
              <button type="button" className={ui.btnGhost} disabled={remove.isPending} onClick={() => remove.mutate(a.id)}>{t("salesAttachments.remove")}</button>
            </li>
          ))}
        </ul>
      )}
      <label className={ui.btnSecondary} style={{ cursor: "pointer" }}>
        {upload.isPending ? t("salesAttachments.uploading") : t("salesAttachments.add")}
        <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" style={{ display: "none" }} disabled={upload.isPending}
          onChange={(e) => { handleFile(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {error ? <p role="alert" style={{ color: "var(--color-negative)", margin: 0 }}>{error}</p> : null}
    </section>
  );
}
