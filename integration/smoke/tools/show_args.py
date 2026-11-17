import json, sys, re

path = sys.argv[1]
for line in open(path, encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    r = json.loads(line)
    raw = r.get("raw", "")
    if '"tool_calls"' in raw and '"arguments"' in raw:
        # 抽出所有 arguments 片段
        args = re.findall(r'"arguments":"((?:[^"\\]|\\.)*)"', raw)
        names = re.findall(r'"name":"([^"]+)"', raw)
        print("names:", names[:3])
        print("args raw:", [a[:300] for a in args[:3]])
        idx = raw.find('"arguments"')
        print("CONTEXT:", raw[max(0, idx - 400): idx + 300])
        break
