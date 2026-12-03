import json, os, re, sys, urllib.request

QWEN_BASE_URL = os.environ.get("QWEN_BASE_URL", "http://127.0.0.1:8090/v1")

bin_dir = os.environ.get("OPENCODE_BIN")
if not bin_dir:
    sys.exit("请设置 OPENCODE_BIN 指向 opencode v1.19.3 的 bin 目录")
exe = os.path.join(bin_dir, "opencode.exe")
data = open(exe, "rb").read()
for pat in [b"OPENCODE_CONFIG", b"XDG_CONFIG_HOME", b"OPENCODE_CONFIG_DIR", b"OPENCODE_HOME", b"OPENCODE_PERMISSION"]:
    idxs = [m.start() for m in re.finditer(pat, data)]
    print("\n==", pat.decode(), len(idxs))
    for i in idxs[:5]:
        s = data[max(0, i - 150): i + 200].decode("utf-8", "replace").replace("\n", "|")
        print("   ...", s)

body = {
    "model": "qwen3.5-4b",
    "messages": [{"role": "user", "content": "say hi in 3 words"}],
    "max_tokens": 60,
    "chat_template_kwargs": {"enable_thinking": False},
}
req = urllib.request.Request(
    f"{QWEN_BASE_URL}/chat/completions",
    data=json.dumps(body).encode(),
    headers={"Content-Type": "application/json"},
)
print("\n== chat ==")
print(urllib.request.urlopen(req, timeout=180).read().decode()[:1500])
