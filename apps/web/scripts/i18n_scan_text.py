"""Finds bare multi-line JSX text lines (text sitting between tags on its own lines)."""
import re, glob, sys
tot = 0
for f in sorted(glob.glob("src/**/*.tsx", recursive=True)):
    ls = open(f, encoding="utf8").read().split("\n"); hits = []
    for i, l in enumerate(ls):
        st = l.strip()
        if not st or st.startswith(("//", "/*", "*", "import", "export", "return", "const", "if", "let", "for", "}", ")", "case", "type", "interface")): continue
        if re.search(r"[=;]|=>|\bconst\b|\breturn\b|^\w+\(|\.\w+\(", st.split("<")[0]) and not re.match(r"^[A-Z+]", st): continue
        if not re.match(r"^(\+ )?[A-Z][A-Za-z'’ ,.:;!?&/\-—()0-9]*[a-z.:?!)]( <|$|<|\{)", st) and not re.match(r"^\+ [A-Z]", st): continue
        prev = ls[i-1].rstrip() if i else ""
        if not (prev.endswith(">") or prev.endswith("}") or prev.endswith("{\" \"}") or re.search(r"[a-z,.]$", prev.strip()) or prev.strip().endswith(">")): continue
        if re.match(r"^[A-Z][a-z]+( [a-z]+)?[;,]?$", st) and "<" not in st: pass
        hits.append((i + 1, st[:100]))
    if hits:
        tot += len(hits); print(len(hits), f)
        if "-v" in sys.argv:
            for h in hits: print("   ", *h)
print("TOTAL", tot)
