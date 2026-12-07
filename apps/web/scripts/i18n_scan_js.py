"""Finds user-facing-looking English string literals in code (not JSX text): title:/label:/hint:/message:/toast/error/ternaries.
python3 scripts/i18n_scan_js.py [-v]"""
import re, glob, sys
verbose = "-v" in sys.argv
pat = re.compile(r'''(?<![\w.$/-])"([A-Z][a-z]+(?: [A-Za-z0-9'’,.:;()&/%—-]+){1,}[.!?…]?)"''')
skip = re.compile(r'(className|import |console\.|throw new|from "|type=|\bkey=|aria-hidden|data-|href=|to=|\bid=|path:|\.test\.|toLocaleString|Intl\.|new Date|format\()')
tot = 0
for f in sorted(glob.glob("src/**/*.ts*", recursive=True)):
    if ".test." in f or "/i18n/" in f or f.endswith("accountNames.ts"): continue
    hits = []
    for i, l in enumerate(open(f, encoding="utf8").read().splitlines(), 1):
        if l.strip().startswith(("//", "*", "/*")) or skip.search(l) or 't("' in l and l.count('"') < 5: continue
        for m in pat.finditer(l):
            hits.append((i, m.group(1)))
    if hits:
        tot += len(hits); print(len(hits), f)
        if verbose:
            for h in hits: print("   ", *h)
print("TOTAL", tot)
