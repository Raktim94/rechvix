-- Bank accounts need an IBAN and BIC for SEPA companies. ifsc_code stays for India companies.
ALTER TABLE bank_accounts ADD COLUMN iban text CHECK (iban IS NULL OR length(iban) BETWEEN 15 AND 34);
ALTER TABLE bank_accounts ADD COLUMN bic text CHECK (bic IS NULL OR length(bic) IN (8, 11));
