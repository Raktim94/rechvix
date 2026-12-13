import * as QR from "qrcode-generator";

/** A UPI ID looks like name@handle. Anything else would make a QR that no payment app can read. */
export const validUpiId = (v: string): boolean => /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,63}$/.test(v.trim());

/** The standard upi://pay link. `amountMinor` (paise) is optional: without it the payer types the amount. */
export function upiLink(o: { upiId: string; name: string; amountMinor?: bigint; note?: string }): string {
  const q = [`pa=${encodeURIComponent(o.upiId.trim())}`, `pn=${encodeURIComponent(o.name.trim() || "Shop")}`];
  if (o.amountMinor && o.amountMinor > 0n) {
    const rupees = o.amountMinor / 100n, paise = o.amountMinor % 100n;
    q.push(`am=${rupees}.${String(paise).padStart(2, "0")}`);
  }
  q.push("cu=INR");
  if (o.note?.trim()) q.push(`tn=${encodeURIComponent(o.note.trim().slice(0, 50))}`);
  return `upi://pay?${q.join("&")}`;
}

/** The QR as rows of dark/light cells, ready to draw with plain Views (no native module). */
export function qrMatrix(text: string): boolean[][] {
  const qr = (QR as unknown as { default?: typeof QR.default }).default ? QR.default(0, "M") : (QR as unknown as (t: number, e: "M") => ReturnType<typeof QR.default>)(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}
