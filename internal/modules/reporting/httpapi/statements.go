package httpapi

import (
	"net/http"
	"time"

	"github.com/shopspring/decimal"

	"rechvix/internal/modules/reporting/domain"
	"rechvix/internal/platform/export"
)

func addStatement(t *export.Table, s domain.Statement) {
	t.Rows = append(t.Rows, []string{s.Title, "", "", ""})
	for _, l := range s.Lines {
		t.Rows = append(t.Rows, []string{"", l.AccountCode, l.AccountName, l.Amount.StringFixed(2)})
	}
	t.Rows = append(t.Rows, []string{"Total " + s.Title, "", "", s.Total.StringFixed(2)})
}

// profitLoss is income less expenses between from and to (default: the books' whole life up to today), read from the
// ledger as the difference of two trial balances.
func (h *Handlers) profitLoss(w http.ResponseWriter, r *http.Request) {
	f, err := parseFilter(r)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	to := time.Now()
	if f.To != nil {
		to = *f.To
	}
	toRows, err := h.svc.TrialBalance(r.Context(), principal(r), to)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	var beforeRows []domain.TrialBalanceRow
	title := "Profit and loss to " + to.Format("2006-01-02")
	if f.From != nil {
		beforeRows, err = h.svc.TrialBalance(r.Context(), principal(r), f.From.AddDate(0, 0, -1))
		if err != nil {
			writeServiceError(w, r, err)
			return
		}
		title = "Profit and loss " + f.From.Format("2006-01-02") + " to " + to.Format("2006-01-02")
	}
	income, expenses, net := domain.ProfitAndLoss(toRows, beforeRows)
	t := export.Table{Title: title, Headers: []string{"Section", "Code", "Account", "Amount"}}
	addStatement(&t, income)
	addStatement(&t, expenses)
	label := "Net profit"
	if net.IsNegative() {
		label = "Net loss"
	}
	t.Rows = append(t.Rows, []string{label, "", "", net.StringFixed(2)})
	writeTable(w, r, t)
}

// balanceSheet is assets, liabilities and equity as of a date, from the trial balance.
func (h *Handlers) balanceSheet(w http.ResponseWriter, r *http.Request) {
	asOf := parseAsOf(r)
	rows, err := h.svc.TrialBalance(r.Context(), principal(r), asOf)
	if err != nil {
		writeServiceError(w, r, err)
		return
	}
	assets, liabilities, equity, balanced := domain.BalanceSheet(rows)
	t := export.Table{Title: "Balance sheet as of " + asOf.Format("2006-01-02"), Headers: []string{"Section", "Code", "Account", "Amount"}}
	addStatement(&t, assets)
	addStatement(&t, liabilities)
	addStatement(&t, equity)
	if !balanced {
		diff := assets.Total.Sub(liabilities.Total.Add(equity.Total))
		t.Rows = append(t.Rows, []string{"Out of balance by", "", "", decimal.NewFromInt(0).Add(diff).StringFixed(2)})
	}
	writeTable(w, r, t)
}
