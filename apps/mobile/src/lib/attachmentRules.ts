/** Files kept with an invoice on the server (a signed challan, the customer's purchase order, a photo of the goods). */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;

export interface Attached { id: string; filename: string; content_type: string; file_size_bytes: number }

/** Why a file can't be attached, in words for the person, or null when it can. The server checks the same rules again. */
export function attachmentProblem(f: { name: string; type: string; size: number }): string | null {
  if (!f.name.trim()) return "This file has no name.";
  if (f.size <= 0) return "This file is empty.";
  if (f.size > MAX_ATTACHMENT_BYTES) return "This file is over 8 MB. Choose a smaller one.";
  if (!(ATTACHMENT_TYPES as readonly string[]).includes(f.type)) return "Choose a photo (PNG, JPEG or WEBP) or a PDF.";
  return null;
}

export const formatSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
