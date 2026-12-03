import json, os, shutil

base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cfg = json.load(open(os.path.join(base, "opencode.json"), encoding="utf-8"))
# 相对 integration/smoke 运行；生成物不含本机绝对路径
cfg["mcp"]["exo"]["command"] = ["node", "shim/server.mjs"]
cfg["mcp"]["exo"]["environment"]["EXO_WIKI_DIR"] = "smoke-shim"
out = os.path.join(base, "smoke-shim")
os.makedirs(out, exist_ok=True)
json.dump(cfg, open(os.path.join(out, "opencode.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
for f in ("api-index.md", "SKILL.md"):
    shutil.copy(os.path.join(base, f), os.path.join(out, f))
print("shim dir ready:", out)
