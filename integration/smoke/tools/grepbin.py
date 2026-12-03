import os, re, sys

bin_dir = os.environ.get("OPENCODE_BIN")
if not bin_dir:
    sys.exit("请设置 OPENCODE_BIN 指向 opencode v1.19.3 的 bin 目录")
path = os.path.join(bin_dir, "opencode.exe")
data = open(path, "rb").read()

pats = sys.argv[1:] or ["chat_template_kwargs", "extraBody", "openai-compatible"]
for pat in pats:
    p = pat.encode()
    idxs = [m.start() for m in re.finditer(re.escape(p), data)]
    print("\n=====", pat, len(idxs))
    for i in idxs[:8]:
        seg = data[max(0, i - 350): i + 350].decode("utf-8", "replace").replace("\n", "|")
        print("  ...", seg, "\n")
