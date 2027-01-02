import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useUnsavedWork } from "../../lib/useUnsavedWork";
import { Trans, useTranslation } from "react-i18next";
import { StatCard } from "../../components/StatCard";
import { WalletIcon } from "../../components/icons";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { accountLabel } from "../../lib/accountNames";
import { formatDate } from "../../lib/dates";
import { formatMoney } from "../../lib/money";
import { useCompanyCurrency } from "../../lib/useOrgContext";
import layout from "../DashboardPage.module.css";
import { ExpenseAttachments } from "./ExpenseAttachments";
import { ALLOWED_TYPES, MAX_ATTACHMENT_BYTES, readFileAsBase64 } from "./attachmentRules";

interface Account {
  ID: string;
  Code: string;
  Name: string;
  AccountType: "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
  IsActive: boolean;
}

interface ExpenseEntry {
  JournalID: string;
  JournalDate: string;
  AccountCode: string;
  AccountName: string;
  Description: string;
  Amount: { amount: string; currency: string };
}

const CASH_BANK_CODES = new Set(["1000", "1010"]);
// "General Expenses" (accounting.domain.CodeGeneralExpenses) is the
// default chart's own catch-all EXPENSE account -- exactly the "Other"
// category a shop owner needs when nothing else fits, it just wasn't
// labeled that way here. Relabeling it in this one picker (not renaming
// the underlying account, which other screens/reports already reference
// by its real name) and requiring the Note field once it's picked is
// what actually makes "type your own expense" work, without inventing a
// second, ad-hoc "free-text category" concept alongside a real
// double-entry chart of accounts.
const OTHER_CATEGORY_CODE = "5990";

function checksum(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/** A thin, shop-owner-friendly UI over accounting.Post — internally
 * these are ordinary two-line balanced journal entries (Debit an
 * expense account, Credit Cash/Bank), the exact "manual adjustment
 * journal" Service.Post's own doc comment already anticipated. Kept out
 * of AccountingPage (the raw chart-of-accounts view) since a shop owner
 * recording "paid ₹500 for electricity" shouldn't need to think in
 * debits/credits to do it. */
export function ExpensesPage() {
  const { t } = useTranslation();
  const currency = useCompanyCurrency();
  const queryClient = useQueryClient();
  const [category, setCategory] = useState("");
  const [paidVia, setPaidVia] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIsoDate);
  const [note, setNote] = useState("");
  const [attachFile, setAttachFile] = useState<File | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);

  const unsaved = useUnsavedWork({
    kind: "expense",
    dirty: !!amount.trim() || !!note.trim(),
    label: [note.trim(), amount.trim()].filter(Boolean).join(" · "),
    data: { category, paidVia, amount, date, note },
    restore: (d) => {
      setCategory(d.category);
      setPaidVia(d.paidVia);
      setAmount(d.amount);
      setDate(d.date);
      setNote(d.note);
    },
  });

  const accounts = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.get<Account[]>("/accounting/accounts"),
  });
  const expenseAccounts = (accounts.data ?? []).filter((a) => a.AccountType === "EXPENSE" && a.IsActive);
  const paidViaAccounts = (accounts.data ?? []).filter((a) => CASH_BANK_CODES.has(a.Code) && a.IsActive);

  // Selects fall back to showing the first option before the user picks
  // one, so the state backing `ready`/submit must be set to match as
  // soon as the accounts they're drawn from load — otherwise the form
  // looks ready (a category is visibly selected) while `ready` is still
  // false because `category` itself is still "".
  useEffect(() => {
    if (!category && expenseAccounts[0]) setCategory(expenseAccounts[0].Code);
  }, [category, expenseAccounts]);
  useEffect(() => {
    if (!paidVia && paidViaAccounts[0]) setPaidVia(paidViaAccounts[0].Code);
  }, [paidVia, paidViaAccounts]);

  const expenses = useQuery({
    queryKey: ["expenses"],
    queryFn: () => api.getListField<ExpenseEntry>("/accounting/expenses?limit=200", "expenses"),
  });

  const todayTotal = (expenses.data ?? [])
    .filter((e) => e.JournalDate.slice(0, 10) === todayIsoDate())
    .reduce((sum, e) => sum + Number(e.Amount.amount), 0);
  const monthTotal = (expenses.data ?? [])
    .filter((e) => e.JournalDate.slice(0, 7) === todayIsoDate().slice(0, 7))
    .reduce((sum, e) => sum + Number(e.Amount.amount), 0);

  const record = useMutation({
    mutationFn: async () => {
      const journal = await api.post<{ ID: string }>("/accounting/journals", {
        source_type: "manual_expense",
        // Same entry sent twice (power cut before the reply) books once; a changed one books anew.
        client_ref: `web-${unsaved.id()}-${checksum(JSON.stringify([category, paidVia, amount, date, note]))}`,
        journal_date: new Date(date).toISOString(),
        description: note,
        lines: [
          { account_code: category, debit: amount, credit: "0", description: note },
          { account_code: paidVia, debit: "0", credit: amount, description: note },
        ],
      });
      if (attachFile) {
        try {
          const base64 = await readFileAsBase64(attachFile);
          await api.post(`/accounting/expenses/${journal.ID}/attachments`, {
            filename: attachFile.name,
            content_type: attachFile.type,
            data_base64: base64,
          });
        } catch (err) {
          // The expense itself is already recorded at this point --
          // don't make a receipt-photo upload failure look like the
          // whole entry failed. Surfaced separately so the shop owner
          // knows to attach it again from the row below instead.
          setAttachError(err instanceof ApiError ? err.message : t("expenses.attachFailed"));
        }
      }
      return journal;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["expenses"] });
      setAmount("");
      setAttachFile(null);
      setNote("");
    },
  });

  const isOther = category === OTHER_CATEGORY_CODE;
  const ready = !!category && !!paidVia && Number(amount) > 0 && (!isOther || note.trim().length > 0);

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("expenses.title")}</h1>
          <p className={layout.subtitle}>{t("expenses.subtitle")}</p>
        </div>
      </div>

      <div className={layout.cardGrid} style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <StatCard label={t("expenses.today")} value={formatMoney({ amount: String(todayTotal), currency })} icon={<WalletIcon />} />
        <StatCard label={t("expenses.month")} value={formatMoney({ amount: String(monthTotal), currency })} icon={<WalletIcon />} />
      </div>

      <div className={layout.panel}>
        <h2>{t("expenses.record")}</h2>
        {accounts.isPending ? (
          <div className={layout.skeleton} style={{ height: 100 }} aria-hidden="true" />
        ) : expenseAccounts.length === 0 || paidViaAccounts.length === 0 ? (
          <p className={layout.emptyState}>
            <Trans i18nKey="expenses.setupFirst" components={{ link: <Link to="/accounting" /> }} />
          </p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (ready) record.mutate();
            }}
          >
            <div className={ui.formGrid}>
              <div className={ui.field}>
                <label htmlFor="expense-category">{t("expenses.category")}</label>
                <select id="expense-category" className={ui.select} value={category || expenseAccounts[0]?.Code} onChange={(e) => setCategory(e.target.value)}>
                  {expenseAccounts.map((a) => (
                    <option key={a.ID} value={a.Code}>
                      {a.Code === OTHER_CATEGORY_CODE ? t("expenses.otherCategory") : accountLabel(t, a.Code, a.Name)}
                    </option>
                  ))}
                </select>
              </div>
              <div className={ui.field}>
                <label htmlFor="expense-paid-via">{t("expenses.paidVia")}</label>
                <select id="expense-paid-via" className={ui.select} value={paidVia || paidViaAccounts[0]?.Code} onChange={(e) => setPaidVia(e.target.value)}>
                  {paidViaAccounts.map((a) => (
                    <option key={a.ID} value={a.Code}>
                      {accountLabel(t, a.Code, a.Name)}
                    </option>
                  ))}
                </select>
              </div>
              <div className={ui.field}>
                <label htmlFor="expense-amount">{t("expenses.amount")}</label>
                <input id="expense-amount" className={ui.input} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              </div>
              <div className={ui.field}>
                <label htmlFor="expense-date">{t("expenses.date")}</label>
                <input id="expense-date" type="date" className={ui.input} value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div className={ui.field} style={{ gridColumn: "span 2" }}>
                <label htmlFor="expense-note">{isOther ? t("expenses.noteRequired") : t("expenses.note")}</label>
                <input
                  id="expense-note"
                  className={ui.input}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={isOther ? t("expenses.notePlaceholderOther") : t("expenses.notePlaceholder")}
                  required={isOther}
                />
              </div>
              <div className={ui.field} style={{ gridColumn: "span 2" }}>
                <label htmlFor="expense-attachment">{t("expenses.attach")}</label>
                <input
                  id="expense-attachment"
                  type="file"
                  className={ui.input}
                  accept="image/png,image/jpeg,image/webp,application/pdf"
                  onChange={(e) => {
                    setAttachError(null);
                    const file = e.target.files?.[0] ?? null;
                    if (file && file.size > MAX_ATTACHMENT_BYTES) {
                      setAttachError(t("expenses.fileTooLarge"));
                      e.target.value = "";
                      return;
                    }
                    if (file && !ALLOWED_TYPES.has(file.type)) {
                      setAttachError(t("expenses.fileType"));
                      e.target.value = "";
                      return;
                    }
                    setAttachFile(file);
                  }}
                />
              </div>
            </div>
            <div className={ui.formActions} style={{ marginTop: 16 }}>
              <button type="submit" className={ui.btnPrimary} disabled={!ready || record.isPending}>
                {record.isPending ? t("expenses.saving") : t("expenses.recordButton")}
              </button>
            </div>
            {record.isError ? (
              <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
                {record.error instanceof ApiError ? record.error.message : t("expenses.recordFailed")}
              </p>
            ) : null}
            {attachError ? (
              <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
                {attachError}
              </p>
            ) : null}
          </form>
        )}
      </div>

      <div className={layout.panel}>
        <h2>{t("expenses.recent")}</h2>
        {expenses.isPending ? (
          <div className={layout.skeleton} style={{ height: 160 }} aria-hidden="true" />
        ) : expenses.isError ? (
          <p className={layout.errorState} role="alert">
            {t("expenses.loadFailed")}
          </p>
        ) : (expenses.data ?? []).length === 0 ? (
          <p className={layout.emptyState}>{t("expenses.none")}</p>
        ) : (
          <div className={ui.tableScroll} tabIndex={0}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th scope="col">{t("expenses.date")}</th>
                  <th scope="col">{t("expenses.category")}</th>
                  <th scope="col">{t("expenses.note")}</th>
                  <th scope="col" className={ui.numCol}>{t("expenses.amount")}</th>
                  <th scope="col">{t("expenses.documents")}</th>
                </tr>
              </thead>
              <tbody>
                {(expenses.data ?? []).map((e) => (
                  <tr key={e.JournalID}>
                    <td>{formatDate(e.JournalDate)}</td>
                    <td>{e.AccountCode ? accountLabel(t, e.AccountCode, e.AccountName) : e.AccountName}</td>
                    <td>{e.Description || "—"}</td>
                    <td className={`num ${ui.numCol}`}>{formatMoney(e.Amount)}</td>
                    <td>
                      <ExpenseAttachments journalId={e.JournalID} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
