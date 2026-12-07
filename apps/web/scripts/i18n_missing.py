"""Lists t("key", {defaultValue: "..."}) calls whose key is absent from en.json. -> {key: english}"""
import re, glob, json, sys
en = json.load(open("src/i18n/locales/en.json", encoding="utf8"))
def has(k):
    n = en
    for p in k.split("."):
        if not isinstance(n, dict) or p not in n: return False
        n = n[p]
    return True
out = {}
pat = re.compile(r'\bt\(\s*"([\w.]+)"\s*,\s*\{\s*defaultValue:\s*("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)', re.S)
for f in glob.glob("src/**/*.ts*", recursive=True):
    for m in pat.finditer(open(f, encoding="utf8").read()):
        k, d = m.group(1), m.group(2)[1:-1]
        if not has(k) and not has(k + "_other"): out[k] = d
json.dump(out, sys.stdout, ensure_ascii=False, indent=1)
