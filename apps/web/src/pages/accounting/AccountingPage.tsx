import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { accountLabel, accountTypeLabel } from "../../lib/accountNames";
import { formatDate } from "../../lib/dates";
import { BankReconciliationPanel } from "../../components/BankReconciliationPanel";
import { FixedAssetsPanel } from "../../components/FixedAssetsPanel";
import { ReceivablesPanel } from "../../components/ReceivablesPanel";
import { ReportTable } from "../../components/ReportTable";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { periodFor, previousQuarter, quarterContaining, type Quarter } from "../../lib/quarters";
import layout from "../DashboardPage.module.css";

interface Account {
  ID: string;
  Code: string;
  Name: string;
  AccountType: string;
  IsActive: boolean;
}

interface FiscalPeriod {
  ID: string;
  StartDate: string;
  EndDate: string;
  Label: string;
  IsLocked: boolean;
  LockedAt: string | null;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}
function firstOfMonthIsoDate(): string {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
}

/** GET/POST /accounting/fiscal-periods and the lock/unlock endpoints
 * existed with zero frontend callers — books could never actually be
 * closed. Locking a period is self-service (accounting.post, the same
 * permission that posts any journal); unlocking one already-locked
 * requires accounting.override_locked_period on the backend (Service.
 * SetPeriodLock) — this panel doesn't duplicate that check, it just
 * shows the server's own rejection if the current user doesn't hold it. */
function FiscalPeriodsPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [startDate, setStartDate] = useState(firstOfMonthIsoDate);
  const [endDate, setEndDate] = useState(todayIsoDate);
  const [label, setLabel] = useState("");

  const periods = useQuery({
    queryKey: ["fiscal-periods"],
    queryFn: () => api.get<FiscalPeriod[]>("/accounting/fiscal-periods"),
  });

  const create = useMutation({
    mutationFn: () =>
      api.post("/accounting/fiscal-periods", {
        start_date: new Date(startDate).toISOString(),
        end_date: new Date(endDate).toISOString(),
        label,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["fiscal-periods"] });
      setLabel("");
      setShowForm(false);
    },
  });

  const setLock = useMutation({
    mutationFn: (vars: { id: string; locked: boolean }) => api.post(`/accounting/fiscal-periods/${vars.id}/${vars.locked ? "lock" : "unlock"}`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["fiscal-periods"] }),
  });

  // One click to close a quarter: reuse the period if it exists, create it if not, then lock it. Locking is never done without a second,
  // explicit confirmation, because it stops anything being posted or backdated into those days until someone with the override permission unlocks it.
  const [confirming, setConfirming] = useState<Quarter | null>(null);
  const today = new Date();
  const quarters = [previousQuarter(today.getFullYear(), today.getMonth() + 1), quarterContaining(today.getFullYear(), today.getMonth() + 1)];
  const closeQuarter = useMutation({
    mutationFn: async (q: Quarter) => {
      const existing = periodFor(periods.data ?? [], q);
      const id = existing?.ID ?? (await api.post<FiscalPeriod>("/accounting/fiscal-periods", { start_date: new Date(q.start).toISOString(), end_date: new Date(q.end).toISOString(), label: q.label })).ID;
      if (!existing?.IsLocked) await api.post(`/accounting/fiscal-periods/${id}/lock`);
    },
    onSuccess: () => { setConfirming(null); void queryClient.invalidateQueries({ queryKey: ["fiscal-periods"] }); },
  });

  return (
    <div className={layout.panel}>
      <div className={ui.toolbar}>
        <h2 style={{ margin: 0 }}>{t("accounting.periods")}</h2>
        <div className={ui.toolbarSpacer} />
        {!showForm ? (
          <button type="button" className={ui.btnPrimary} onClick={() => setShowForm(true)}>
            {t("accounting.newPeriod")}
          </button>
        ) : null}
      </div>
      <p className={layout.subtitle} style={{ marginBottom: 16 }}>
        {t("accounting.lockHint")}
      </p>

      <div role="group" aria-label={t("accounting.closeQuarter")} style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
        <strong>{t("accounting.closeQuarter")}</strong>
        {quarters.map((q, i) => {
          const found = periodFor(periods.data ?? [], q);
          const locked = !!found?.IsLocked;
          return (
            <div key={q.label} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ minWidth: 170 }}>{i === 0 ? t("accounting.lastQuarter") : t("accounting.thisQuarter")}: {q.label}</span>
              {locked ? <span className={ui.badge} data-tone="positive">{t("accounting.locked")}</span> : confirming?.label === q.label ? (
                <>
                  <span role="alert">{i === 1 ? `${t("accounting.notOver")} ` : ""}{t("accounting.lockConfirm", { label: q.label })}</span>
                  <button type="button" className={ui.btnPrimary} disabled={closeQuarter.isPending} onClick={() => closeQuarter.mutate(q)}>{closeQuarter.isPending ? t("accounting.locking") : t("accounting.yesLock", { label: q.label })}</button>
                  <button type="button" className={ui.btnGhost} onClick={() => setConfirming(null)}>{t("accounting.cancel")}</button>
                </>
              ) : (
                <button type="button" className={ui.btnSecondary} disabled={periods.isLoading} onClick={() => { closeQuarter.reset(); setConfirming(q); }}>{found ? t("accounting.lockThis") : t("accounting.createLock")}</button>
              )}
            </div>
          );
        })}
        {closeQuarter.isError ? <p role="alert" style={{ color: "var(--color-negative)" }}>{closeQuarter.error instanceof ApiError ? closeQuarter.error.message : t("accounting.closeFailed")}</p> : null}
      </div>

      {showForm ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim() && startDate && endDate) create.mutate();
          }}
          style={{ marginBottom: 20 }}
        >
          <div className={ui.formGrid}>
            <div className={ui.field}>
              <label htmlFor="fp-label">{t("accounting.label")}</label>
              <input id="fp-label" className={ui.input} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("accounting.labelPlaceholder")} required />
            </div>
            <div className={ui.field}>
              <label htmlFor="fp-start">{t("accounting.startDate")}</label>
              <input id="fp-start" type="date" className={ui.input} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div className={ui.field}>
              <label htmlFor="fp-end">{t("accounting.endDate")}</label>
              <input id="fp-end" type="date" className={ui.input} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </div>
          </div>
          <div className={ui.formActions} style={{ marginTop: 12 }}>
            <button type="button" className={ui.btnSecondary} onClick={() => setShowForm(false)}>
              {t("accounting.cancel")}
            </button>
            <button type="submit" className={ui.btnPrimary} disabled={!label.trim() || create.isPending}>
              {create.isPending ? t("accounting.adding") : t("accounting.addPeriod")}
            </button>
          </div>
          {create.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
              {create.error instanceof ApiError ? create.error.message : t("accounting.periodFailed")}
            </p>
          ) : null}
        </form>
      ) : null}

      {periods.isPending ? (
        <div className={layout.skeleton} style={{ height: 80 }} aria-hidden="true" />
      ) : (periods.data ?? []).length === 0 ? (
        <p className={layout.emptyState}>{t("accounting.noPeriods")}</p>
      ) : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th scope="col">{t("accounting.col.label")}</th>
                <th scope="col">{t("accounting.col.start")}</th>
                <th scope="col">{t("accounting.col.end")}</th>
                <th scope="col">{t("accounting.col.status")}</th>
                <th scope="col"><span className="srOnly">{t("accounting.col.actions")}</span></th>
              </tr>
            </thead>
            <tbody>
              {(periods.data ?? []).map((p) => (
                <tr key={p.ID}>
                  <td>{p.Label}</td>
                  <td>{formatDate(p.StartDate)}</td>
                  <td>{formatDate(p.EndDate)}</td>
                  <td>
                    <span className={ui.badge} data-tone={p.IsLocked ? "warning" : "positive"}>
                      {p.IsLocked ? t("accounting.locked") : t("accounting.open")}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className={p.IsLocked ? ui.btnSecondary : ui.btnGhost}
                      disabled={setLock.isPending}
                      onClick={() => setLock.mutate({ id: p.ID, locked: !p.IsLocked })}
                    >
                      {p.IsLocked ? t("accounting.unlock") : t("accounting.lock")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {setLock.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
          {setLock.error instanceof ApiError ? setLock.error.message : t("accounting.lockFailed")}
        </p>
      ) : null}
    </div>
  );
}

export function AccountingPage() {
  const { t } = useTranslation();
  const accounts = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.get<Account[]>("/accounting/accounts"),
  });

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("accounting.title")}</h1>
          <p className={layout.subtitle}>{t("accounting.subtitle")}</p>
        </div>
        <Link to="/expenses" className={ui.btnPrimary}>
          {t("accounting.recordExpense")}
        </Link>
      </div>

      <div className={layout.panel}>
        <h2>{t("accounting.trialBalance")}</h2>
        <ReportTable path="/reports/accounting/trial-balance?format=json" />
      </div>

      <div className={layout.panel}>
        <h2>{t("accounting.receivables")}</h2>
        <ReceivablesPanel />
      </div>

      <div className={layout.panel}>
        <h2>{t("accounting.receivablesExport")}</h2>
        <ReportTable path="/reports/accounting/receivables?format=json" emptyLabel={t("accounting.noReceivables")} />
      </div>

      <div className={layout.panel}>
        <h2>{t("accounting.payables")}</h2>
        <ReportTable path="/reports/accounting/payables?format=json" emptyLabel={t("accounting.noPayables")} />
      </div>

      <div className={layout.panel}>
        <h2>{t("accounting.chart")}</h2>
        {accounts.isError ? (
          <p className={layout.errorState} role="alert">
            {t("accounting.chartFailed")}
          </p>
        ) : accounts.isPending ? (
          <div className={layout.skeleton} style={{ height: 200 }} aria-hidden="true" />
        ) : accounts.data.length === 0 ? (
          <p className={layout.emptyState}>{t("accounting.chartEmpty")}</p>
        ) : (
          <div className={ui.tableScroll} tabIndex={0}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th scope="col">{t("accounting.col.code")}</th>
                  <th scope="col">{t("accounting.col.name")}</th>
                  <th scope="col">{t("accounting.col.type")}</th>
                </tr>
              </thead>
              <tbody>
                {accounts.data.map((a) => (
                  <tr key={a.ID}>
                    <td className="num">{a.Code}</td>
                    <td>{accountLabel(t, a.Code, a.Name)}</td>
                    <td>{accountTypeLabel(t, a.AccountType)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <BankReconciliationPanel />

      <FixedAssetsPanel />

      <FiscalPeriodsPanel />
    </div>
  );
}
