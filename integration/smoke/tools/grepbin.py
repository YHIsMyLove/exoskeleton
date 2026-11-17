import re, sys

path = r"C:\Program Files\nodejs\node_modules\opencode-ai\bin\opencode.exe"
data = open(path, "rb").read()

pats = sys.argv[1:] or ["chat_template_kwargs", "extraBody", "openai-compatible"]
for pat in pats:
    p = pat.encode()
    idxs = [m.start() for m in re.finditer(re.escape(p), data)]
    print("\n=====", pat, len(idxs))
    for i in idxs[:8]:
        seg = data[max(0, i - 350): i + 350].decode("utf-8", "replace").replace("\n", "|")
        print("  ...", seg, "\n")
