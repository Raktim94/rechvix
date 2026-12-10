package httpapi

import "testing"

func TestCopyLabel_OnlyKnownChoices(t *testing.T) {
	for in, want := range map[string]string{
		"original": "Original for recipient", " Duplicate ": "Duplicate for transporter", "TRIPLICATE": "Triplicate for supplier",
		"": "", "<script>": "", "original for hackers": "",
	} {
		if got := copyLabel(in); got != want {
			t.Errorf("copyLabel(%q) = %q, want %q", in, got, want)
		}
	}
}
