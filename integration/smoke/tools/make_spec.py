# 从旧 _api-index.json 反推一份最小 OpenAPI 3.0 spec（operationId=id），
# 用于复跑生成器、验证 pathParams 新字段；不改 packages/**，只写 smoke 目录。
import json, os, collections, sys

src = os.environ.get("EXO_API_INDEX")
if not src:
    sys.exit("请设置 EXO_API_INDEX 指向旧的 _api-index.json（含 apis[].requiredParams）")
out_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "artifacts")
os.makedirs(out_dir, exist_ok=True)

old = json.load(open(src, encoding="utf-8"))
paths = collections.OrderedDict()
for api in old["apis"]:
    item = paths.setdefault(api["path"], {})
    item[api["method"].lower()] = {
        "operationId": api["id"],
        "summary": api.get("summary", ""),
        "tags": [api["id"].split("_")[0] + "-" + api["id"].split("_")[1] if "_" in api["id"] else "default"],
        "parameters": [
            {
                "name": p,
                "in": "path" if "{" + p + "}" in api["path"] else "query",
                "required": True,
                "schema": {"type": "string"},
            }
            for p in api.get("requiredParams", [])
        ],
        "responses": {"200": {"description": "ok"}},
    }

spec = {
    "openapi": "3.0.0",
    "info": {"title": "gaea AI 平台", "version": "1.0.0"},
    "paths": paths,
}
spec_path = os.path.join(out_dir, "openapi.json")
json.dump(spec, open(spec_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("spec:", spec_path, "paths:", len(paths), "ops:", sum(len(v) for v in paths.values()))
