-- A photo or PDF kept with a sales document (a signed delivery challan, a purchase order from the customer, a photo of
-- the goods). Stored as bytea like expense_attachments (migration 0040): no separate object store to run for a modest number
-- of small files, and the CHECK caps any one file at 8 MB.
CREATE TABLE sales_document_attachments (
    id                uuid PRIMARY KEY,
    organisation_id   uuid NOT NULL REFERENCES organisations(id),
    sales_document_id uuid NOT NULL REFERENCES sales_documents(id),
    filename          text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
    content_type      text NOT NULL,
    file_data         bytea NOT NULL,
    file_size_bytes   bigint NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 8388608),
    created_by        uuid NOT NULL REFERENCES users(id),
    created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_sales_document_attachments_document ON sales_document_attachments(sales_document_id);

ALTER TABLE sales_document_attachments ENABLE ROW LEVEL SECURITY;
CREATE POLICY sales_document_attachments_tenant_isolation ON sales_document_attachments
    USING (organisation_id = NULLIF(current_setting('app.current_organisation_id', true), '')::uuid)
    WITH CHECK (organisation_id = NULLIF(current_setting('app.current_organisation_id', true), '')::uuid);
