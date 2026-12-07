"""Counts hard-coded English in JSX per file. `python3 scripts/i18n_scan.py [files...]`"""
import re, glob, sys
files = sys.argv[1:] or sorted(glob.glob("src/**/*.tsx", recursive=True))
total = 0
for f in files:
    s = open(f, encoding="utf8").read()
    hits = []
    for i, l in enumerate(s.splitlines(), 1):
        st = l.strip()
        if st.startswith(("//", "*", "/*", "import ")): continue
        if re.search(r">\s*[A-Z][A-Za-z][^<>{}\n]{3,}\s*<", l) or re.search(r"(placeholder|title|aria-label|label)=\"[A-Za-z]{3}", l) or re.fullmatch(r"[A-Z][A-Za-z ,.'’!?\-—…]{6,}", st):
            hits.append((i, st[:110]))
    total += len(hits)
    if len(files) <= 3:
        for h in hits: print(f, *h)
    elif hits: print(len(hits), f)
print("TOTAL", total)
