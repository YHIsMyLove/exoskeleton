import json, re, sys, urllib.request

exe = r"C:\Program Files\nodejs\node_modules\opencode-ai\bin\opencode.exe"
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
    "http://192.168.3.166:8090/v1/chat/completions",
    data=json.dumps(body).encode(),
    headers={"Content-Type": "application/json"},
)
print("\n== chat ==")
print(urllib.request.urlopen(req, timeout=180).read().decode()[:1500])
