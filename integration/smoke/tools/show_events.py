import json, sys

path = sys.argv[1]
for line in open(path, encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    try:
        r = json.loads(line)
    except Exception:
        continue
    p = r.get("part", {})
    t = r.get("type")
    if t == "tool_use":
        st = p.get("state") or {}
        print("TOOL", p.get("tool"), "| input=", json.dumps(st.get("input", {}), ensure_ascii=False)[:300])
        print("     status=", st.get("status"), "output=", str(st.get("output", ""))[:300].replace("\n", "\\n"))
    elif t == "text":
        print("TEXT:", (p.get("text") or "")[:300].replace("\n", "\\n"))
    elif t == "step_finish":
        print("STEP_FINISH", json.dumps(p.get("tokens") or {}, ensure_ascii=False))
    elif t == "error":
        print("ERROR:", json.dumps(p, ensure_ascii=False)[:600])
