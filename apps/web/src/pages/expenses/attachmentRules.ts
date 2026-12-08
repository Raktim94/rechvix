import i18n from "../../i18n";
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // mirrors accounting.app's maxExpenseAttachmentBytes
export const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      resolve(dataUrl.slice(dataUrl.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error(i18n.t("msgs.expenseAttachments.couldNotReadThisFile")));
    reader.readAsDataURL(file);
  });
}
