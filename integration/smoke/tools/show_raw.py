import json, sys

path = sys.argv[1]
hits = []
for line in open(path, encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    r = json.loads(line)
    raw = r.get("raw", "")
    if "tool_calls" in raw or "function_call" in raw:
        hits.append(r)
print("responses with tool_calls:", len(hits))
if hits:
    print(hits[0]["raw"][:4000])
