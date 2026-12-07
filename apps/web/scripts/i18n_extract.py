"""Codemod: wrap simple hard-coded JSX text / attribute literals in t() and add the hook.
  python3 scripts/i18n_extract.py FILE [--write]     -> prints the extracted English strings; with --write edits the file
Keys are  <ns>.<slug>  (ns = file base name in camelCase); identical English text in one file shares a key.
Writes scripts/pending/<ns>.json  {key: english}. Translate with scripts/i18n_translate.py."""
import re, sys, json, os
f = sys.argv[1]; write = "--write" in sys.argv
src = open(f, encoding="utf8").read(); lines = src.split("\n")
base = os.path.basename(f).rsplit(".", 1)[0]
base = re.sub(r"(Page|Panel)$", "", base) or base
ns = base[0].lower() + base[1:]
TXT = re.compile(r"(?<![=\-\w])>([^<>{}\n]*[A-Za-zऀ-ॿ][^<>{}\n]*)<")
ATTR = re.compile(r'\b(placeholder|title|aria-label|label|alt)="([^"{}]*[A-Za-z][^"{}]*)"')
def ok(s):
    s2 = s.strip()
    if len(s2) < 2 or not re.search(r"[A-Za-z]", s2): return False
    if re.fullmatch(r"[\w./:#-]+", s2) and not s2[0].isupper(): return False   # identifiers, paths
    if "&" in s2 and ";" in s2: return False
    if re.search(r"React\.|=>|\w\(|\bconst\b|\buse[A-Z]|[;=]\s*$|\|\||&&", s2): return False
    return True
def slug(s):
    w = re.findall(r"[A-Za-z0-9]+", s)[:5]
    return (w[0].lower() + "".join(x.capitalize() for x in w[1:])) if w else "text"
keys = {}; text2key = {}
def key_for(s):
    s = s.strip()
    if s in text2key: return text2key[s]
    k = f"{ns}.{slug(s)}"; n = 2; base_k = k
    while k in keys: k = f"{base_k}{n}"; n += 1
    keys[k] = s; text2key[s] = k; return k
edits = []  # (line_idx, newline)
used_lines = set()
for i, l in enumerate(lines):
    st = l.strip()
    if st.startswith(("//", "*", "/*", "import ", "{/*")): continue
    nl = l
    def rt(m):
        s = m.group(1)
        if not ok(s) or s != s.strip() and False: return m.group(0)
        lead = s[:len(s) - len(s.lstrip())]; trail = s[len(s.rstrip()):]
        return ">" + lead + '{t("%s")}' % key_for(s) + trail + "<"
    nl = TXT.sub(rt, nl)
    def ra(m):
        if not ok(m.group(2)): return m.group(0)
        return '%s={t("%s")}' % (m.group(1), key_for(m.group(2)))
    nl = ATTR.sub(ra, nl)
    # bare text line between tags (multi-line JSX text)
    if nl == l and re.fullmatch(r"[A-Zऀ-ॿ][^<>{}=;()\[\]`\"]*[A-Za-z.?!:…)]", st) and ok(st) and i > 0 and lines[i-1].rstrip().endswith(">") and i + 1 < len(lines) and lines[i+1].lstrip().startswith(("<", "{")):
        ind = l[:len(l) - len(l.lstrip())]; nl = ind + '{t("%s")}' % key_for(st)
    if nl != l: edits.append((i, nl))
if not edits: print("nothing"); sys.exit()
# find enclosing component for each edit and make sure it has the hook
DECL = re.compile(r"^(export\s+)?(default\s+)?(async\s+)?(function\s+\w+|const\s+\w+\s*(:[^=]+)?=\s*(\(|async|\w+\s*=>|React\.memo|memo|forwardRef))")
def body_start(di):
    depth = 0; seen_paren = False
    for j in range(di, min(di + 40, len(lines))):
        for c, ch in enumerate(lines[j]):
            if ch in "([": depth += 1; seen_paren = True
            elif ch in ")]": depth -= 1
            elif ch == "{" and seen_paren and depth == 0: return j
    return None
need = {}
for i, _ in edits:
    d = None
    for j in range(i, -1, -1):
        if DECL.match(lines[j]): d = j; break
    if d is None: print("NO COMPONENT for line", i + 1, file=sys.stderr); continue
    need[d] = True
inserts = []
for d in sorted(need):
    b = body_start(d)
    if b is None: print("no body for decl line", d + 1, lines[d][:60], file=sys.stderr); continue
    nxt = "\n".join(lines[b:b + 6])
    if "useTranslation()" in nxt: continue
    inserts.append(b)
print(f"{len(keys)} strings, {len(edits)} lines, hooks in {len(inserts)} components")
for k, v in keys.items(): print(k, "=", v[:90])
if write:
    for i, nl in edits: lines[i] = nl
    for b in sorted(inserts, reverse=True): lines.insert(b + 1, "  const { t } = useTranslation();")
    out = "\n".join(lines)
    if "useTranslation" in out and "from \"react-i18next\"" not in out:
        out = re.sub(r"^(import [^\n]*\n)", r'\1import { useTranslation } from "react-i18next";\n', out, count=1)
    open(f, "w", encoding="utf8").write(out)
    os.makedirs(os.path.join(os.path.dirname(__file__), "pending"), exist_ok=True)
    json.dump(keys, open(os.path.join(os.path.dirname(__file__), "pending", ns + ".json"), "w", encoding="utf8"), ensure_ascii=False, indent=1)
