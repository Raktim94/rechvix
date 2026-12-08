// Package iban validates bank account identifiers shared by accounting and SEPA.
package iban

import (
	"errors"
	"regexp"
	"strings"
)

var (
	ibanRe = regexp.MustCompile(`^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$`)
	bicRe  = regexp.MustCompile(`^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$`)
)

// Normalize removes spaces and dashes, upper-cases, and checks the ISO 13616
// structure and mod-97 checksum.
func Normalize(s string) (string, error) {
	iban := strings.ToUpper(strings.ReplaceAll(strings.ReplaceAll(s, " ", ""), "-", ""))
	if !ibanRe.MatchString(iban) {
		return "", errors.New("that does not look like an IBAN")
	}
	rearranged := iban[4:] + iban[:4]
	rem := 0
	for _, r := range rearranged {
		if r >= '0' && r <= '9' {
			rem = (rem*10 + int(r-'0')) % 97
		} else {
			rem = (rem*100 + int(r-'A') + 10) % 97
		}
	}
	if rem != 1 {
		return "", errors.New("the IBAN checksum is wrong, check for a typing mistake")
	}
	return iban, nil
}

// NormalizeBIC upper-cases and validates an 8 or 11 character BIC.
func NormalizeBIC(s string) (string, error) {
	bic := strings.ToUpper(strings.ReplaceAll(s, " ", ""))
	if !bicRe.MatchString(bic) {
		return "", errors.New("that does not look like a BIC (8 or 11 characters)")
	}
	return bic, nil
}
