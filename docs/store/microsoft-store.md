# Microsoft Store submission, Rechvix for Windows

Store ID 9NMPSP7CR5RW. Upload `Rechvix-StoreSubmission.msix` (from a green "Desktop MSIX" run, checked by "MSIX certification check (WACK)").

| Field | Value |
|---|---|
| Product name | Rechvix: GST Billing & Inventory (must equal the manifest DisplayName) |
| Category | Business |
| Price | Free |
| Markets | All, India first |
| Privacy policy URL | https://rechvix.nodedr.com/privacy |
| Website | https://rechvix.nodedr.com |
| Support contact | mail@raktimranjit.com |
| Age rating | Questionnaire: no violence, no user-to-user communication, no purchases, no location sharing |

## Short description
GST billing, stock and accounts that run on your own PC, with no account and no internet needed.

## Description
Rechvix is billing and inventory software for shops, traders and service businesses. Everything runs on your computer: open the app, set up your
business and make your first invoice.

- GST tax invoices with CGST, SGST or IGST worked out from the place of supply, with a UPI QR code on the printed invoice
- Print or save invoices as PDF
- Customers, part payments, overdue dues and reminders
- Stock that goes down when you bill, with low-stock alerts
- Purchases, expenses, ledger, profit and loss and balance sheet
- Reports with CSV, Excel and PDF export
- Encrypted backup and restore of all your data
- English, Hindi, Spanish, French, German, Italian, Portuguese and Dutch

Your records stay in a database on this PC. No ads, no tracking. Rechvix is open source (AGPL-3.0).

Uninstalling removes the database, so download a backup from Setup > Backup first.

## What's new in this version
Backup and restore, invoice printing and links now work in the Windows app. A new install opens straight on business setup.

## Product features (one per line in Partner Center)
GST invoices and UPI QR
Works offline, data stays on your PC
Stock and low-stock alerts
Dues, part payments and reminders
Profit and loss and balance sheet
Encrypted backup and restore

## Search terms (7 at most)
gst billing, invoice, billing software, inventory, accounting, shop billing, gst invoice

## Notes for certification
No sign-in or test account is needed. On first launch the app sets up a local database (about 20 seconds) and shows "Set up your business".
Enter any business name, pick India and a state, and choose any name, e-mail and password; the account exists only on this PC.
The app starts two bundled child processes, the Rechvix server and PostgreSQL. Both listen on 127.0.0.1 only and stop when the app closes.

## runFullTrust justification
Rechvix is a packaged Win32 desktop application. It runs a bundled local database (PostgreSQL) and application server as child processes on the
loopback interface, which requires full trust.
