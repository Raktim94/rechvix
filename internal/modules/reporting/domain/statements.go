package domain

import "github.com/shopspring/decimal"

// StatementLine is one account on a profit and loss or balance sheet.
type StatementLine struct {
	AccountCode string
	AccountName string
	Amount      decimal.Decimal
}

// Statement is a titled group of lines with its total (e.g. "Assets").
type Statement struct {
	Title string
	Lines []StatementLine
	Total decimal.Decimal
}

// balance is a trial-balance row reduced to one signed amount in the sign natural to its account type: debit minus credit
// for assets and expenses, credit minus debit for liabilities, equity and income.
type balance struct {
	code, name, typ string
	amount          decimal.Decimal
}

func balances(rows []TrialBalanceRow) []balance {
	out := make([]balance, 0, len(rows))
	for _, r := range rows {
		a := r.Credit.Decimal().Sub(r.Debit.Decimal())
		if r.AccountType == "ASSET" || r.AccountType == "EXPENSE" {
			a = a.Neg()
		}
		out = append(out, balance{r.AccountCode, r.AccountName, r.AccountType, a})
	}
	return out
}

func group(title string, bs []balance, typ string) Statement {
	s := Statement{Title: title}
	for _, b := range bs {
		if b.typ != typ || b.amount.IsZero() {
			continue
		}
		s.Lines = append(s.Lines, StatementLine{AccountCode: b.code, AccountName: b.name, Amount: b.amount})
		s.Total = s.Total.Add(b.amount)
	}
	return s
}

// ProfitAndLoss is income less expenses over a period. `to` is the trial balance at the end of the period and `before` the
// trial balance on the day before it starts (nil = since the books began): the movement in each income and expense account
// is the difference. Net is negative for a loss.
func ProfitAndLoss(to, before []TrialBalanceRow) (income, expenses Statement, net decimal.Decimal) {
	prev := map[string]decimal.Decimal{}
	for _, b := range balances(before) {
		prev[b.code] = b.amount
	}
	var moved []balance
	for _, b := range balances(to) {
		if b.typ != "INCOME" && b.typ != "EXPENSE" {
			continue
		}
		b.amount = b.amount.Sub(prev[b.code])
		moved = append(moved, b)
	}
	income = group("Income", moved, "INCOME")
	expenses = group("Expenses", moved, "EXPENSE")
	return income, expenses, income.Total.Sub(expenses.Total)
}

// BalanceSheet reads assets, liabilities and equity from a trial balance. Profit not yet moved to equity (income less
// expenses to date) is shown as its own equity line so the sheet balances: assets = liabilities + equity.
func BalanceSheet(tb []TrialBalanceRow) (assets, liabilities, equity Statement, balanced bool) {
	bs := balances(tb)
	assets = group("Assets", bs, "ASSET")
	liabilities = group("Liabilities", bs, "LIABILITY")
	equity = group("Equity", bs, "EQUITY")
	earnings := group("Income", bs, "INCOME").Total.Sub(group("Expenses", bs, "EXPENSE").Total)
	if !earnings.IsZero() {
		equity.Lines = append(equity.Lines, StatementLine{AccountName: "Profit to date, not yet closed to equity", Amount: earnings})
		equity.Total = equity.Total.Add(earnings)
	}
	return assets, liabilities, equity, assets.Total.Equal(liabilities.Total.Add(equity.Total))
}
