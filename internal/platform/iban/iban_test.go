package iban

import "testing"

func TestNormalizeAcceptsValidIBAN(t *testing.T) {
	for _, in := range []string{"ES91 2100 0418 4502 0005 1332", "gb82 west 1234 5698 7654 32", "DE89-3704-0044-0532-0130-00"} {
		if _, err := Normalize(in); err != nil {
			t.Errorf("Normalize(%q) rejected a valid IBAN: %v", in, err)
		}
	}
}

func TestNormalizeRejectsBadChecksumAndShape(t *testing.T) {
	for _, in := range []string{"ES91 2100 0418 4502 0005 1333", "ES9", "not an iban", ""} {
		if _, err := Normalize(in); err == nil {
			t.Errorf("Normalize(%q) accepted an invalid IBAN", in)
		}
	}
}

func TestNormalizeBIC(t *testing.T) {
	if got, err := NormalizeBIC("caixesbbxxx"); err != nil || got != "CAIXESBBXXX" {
		t.Errorf("NormalizeBIC = %q, %v", got, err)
	}
	if _, err := NormalizeBIC("CAIX"); err == nil {
		t.Error("short BIC accepted")
	}
}
