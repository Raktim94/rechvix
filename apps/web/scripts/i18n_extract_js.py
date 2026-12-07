"""Codemod for English literals in code (not JSX text): replaces "Text here" with i18n.t("ns.slug") on safe lines.
python3 scripts/i18n_extract_js.py [--write]  -> writes scripts/pending/_js.json {key: english}"""
import re, glob, sys, json, os
write = "--write" in sys.argv
pat = re.compile(r'''(?<![\w.$/-])"([A-Z][a-z]+(?: [A-Za-z0-9'’,.:;()&/%—-]+){1,}[.!?…]?)"''')
skipf = ("gstStateCodes", "printTemplates", "printThemes", "crmLogic", "sales/types", "ShortcutsDialog", "accountNames", "bankStatement")
skipv = {"Source Sans 3","Asha General Stores","Asha Verma","Basmati Rice 5kg","Bulk Traders","Amul Butter 500g","Head Office","Main Warehouse","Wants a quote","Wants a quote for billing software","Bank transfer"}
skipl = re.compile(r'(className|import |console\.|throw new|from "|type=|\bkey=|aria-hidden|data-|href=|to=|\bid=|path:|toLocaleString|Intl\.|new Date|format\(|===|!==|case |\.includes\(|fontFamily|defaultValue|=> \{ *return "|^\s*[A-Z_]+:\s*")')
keys = {}; text2key = {}
def slug(s):
    w = re.findall(r"[A-Za-z0-9]+", s)[:5]
    return w[0].lower() + "".join(x.capitalize() for x in w[1:])
for f in sorted(glob.glob("src/**/*.ts*", recursive=True)):
    if ".test." in f or "/i18n/" in f or any(s in f for s in skipf): continue
    base = os.path.basename(f).rsplit(".", 1)[0]; ns = "msgs." + base[0].lower() + base[1:]
    lines = open(f, encoding="utf8").read().split("\n"); changed = False
    for i, l in enumerate(lines):
        st = l.strip()
        if st.startswith(("//", "*", "/*")) or skipl.search(l): continue
        if len(l) - len(l.lstrip()) < 4: continue
        if re.search(r"^\s*[a-z]\w*:\s*\"", l) and not re.search(r"(label|title|hint|message|text|placeholder|description|cta)\s*:", l): continue
        def rp(m):
            s = m.group(1)
            if s in skipv: return m.group(0)
            if (f, s) in text2key: k = text2key[(f, s)]
            else:
                k = f"{ns}.{slug(s)}"; n = 2; b = k
                while k in keys and keys[k] != s: k = f"{b}{n}"; n += 1
                keys[k] = s; text2key[(f, s)] = k
            pre = l[:m.start()]
            call = f'i18n.t("{k}")'
            return "{" + call + "}" if pre.endswith("=") else call
        nl = pat.sub(rp, l)
        if nl != l: lines[i] = nl; changed = True
    if changed and write:
        out = "\n".join(lines)
        if "import i18n from" not in out:
            depth = "../" * (f.count("/") - 1)
            imp = f'import i18n from "{depth}i18n";' if depth else 'import i18n from "./i18n";'
            out = re.sub(r"^(import [^\n]*\n)", lambda m: m.group(1) + imp + "\n", out, count=1)
        open(f, "w", encoding="utf8").write(out)
print(len(keys), "keys")
if write: json.dump(keys, open("scripts/pending/_js.json", "w", encoding="utf8"), ensure_ascii=False, indent=1)
