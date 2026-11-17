import json, sys

path = sys.argv[1]
seen = []
for line in open(path, encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    try:
        r = json.loads(line)
    except Exception:
        continue
    p = r.get("part", {})
    if r.get("type") == "tool_use" and p.get("tool") == "exo_call_api":
        st = p.get("state") or {}
        err = st.get("error") or ""
        if err and err not in seen:
            seen.append(err)
            print("INPUT:", json.dumps(st.get("input", {}), ensure_ascii=False))
            print("ERROR:", str(err)[:200])
            print()
