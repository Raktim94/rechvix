package domain

import (
	"testing"

	"github.com/shopspring/decimal"

	"rechvix/internal/platform/money"
)

func row(code, typ string, debit, credit string) TrialBalanceRow {
	d, _ := money.New(decimal.RequireFromString(debit), "INR")
	c, _ := money.New(decimal.RequireFromString(credit), "INR")
	return TrialBalanceRow{AccountCode: code, AccountName: "acct " + code, AccountType: typ, Debit: d, Credit: c}
}

// Capital 1000 in, goods sold for 600 cash, rent 150 paid, bought a 200 asset on credit.
var books = []TrialBalanceRow{
	row("1000", "ASSET", "1450", "0"), // cash: 1000 + 600 - 150
	row("1500", "ASSET", "200", "0"),
	row("2000", "LIABILITY", "0", "200"),
	row("3000", "EQUITY", "0", "1000"),
	row("4000", "INCOME", "0", "600"),
	row("5000", "EXPENSE", "150", "0"),
}

func TestBalanceSheet_BalancesAndShowsProfit(t *testing.T) {
	a, l, e, ok := BalanceSheet(books)
	if !ok {
		t.Fatalf("sheet does not balance: assets %s, liabilities %s, equity %s", a.Total, l.Total, e.Total)
	}
	if !a.Total.Equal(decimal.NewFromInt(1650)) || !l.Total.Equal(decimal.NewFromInt(200)) || !e.Total.Equal(decimal.NewFromInt(1450)) {
		t.Fatalf("totals: %s / %s / %s", a.Total, l.Total, e.Total)
	}
}

func TestProfitAndLoss_PeriodIsTheMovementBetweenTwoDates(t *testing.T) {
	before := []TrialBalanceRow{row("4000", "INCOME", "0", "100"), row("5000", "EXPENSE", "30", "0")}
	inc, exp, net := ProfitAndLoss(books, before)
	if !inc.Total.Equal(decimal.NewFromInt(500)) || !exp.Total.Equal(decimal.NewFromInt(120)) || !net.Equal(decimal.NewFromInt(380)) {
		t.Fatalf("period: income %s expenses %s net %s", inc.Total, exp.Total, net)
	}
	_, _, all := ProfitAndLoss(books, nil)
	if !all.Equal(decimal.NewFromInt(450)) {
		t.Fatalf("since the books began: %s", all)
	}
}

func TestProfitAndLoss_LossIsNegative(t *testing.T) {
	_, _, net := ProfitAndLoss([]TrialBalanceRow{row("5000", "EXPENSE", "80", "0")}, nil)
	if !net.Equal(decimal.NewFromInt(-80)) {
		t.Fatalf("net %s", net)
	}
}
