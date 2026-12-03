# 变体实验：判断 arguments={} 是模型问题还是 schema 结构问题（llama.cpp grammar 约束）
import json, os, urllib.request, copy

BASE = os.environ.get("QWEN_BASE_URL", "http://127.0.0.1:8090/v1") + "/chat/completions"
INDEX = """- [proxy_tasks_operation_ImageTaskStatusQuery] GET /gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/{task_id} — 影像图像任务进度查询 — 必填：task_id
- [proxy_tasks_operation_ImageTaskCancel] POST /gaeaAI/AI/tasks/operation/ImageTaskCancel/{task_id} — 影像图像任务取消 — 必填：task_id
"""
SYS = f"你是一个接口调用助手。只能使用清单里的 id。\n\n{INDEX}\n调用 call_api 工具，把 id 传给 id 参数。"

VARIANTS = {
    "A 原始 schema（anyOf + required:[] + type 数组）": {
        "type": "object",
        "properties": {
            "id": {"type": "string", "description": "api-index.md 里列出的接口 id"},
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE"]},
            "path": {"type": "string"},
            "query": {"type": "object", "additionalProperties": {"type": ["string", "number", "boolean"]}},
            "body": {"anyOf": [{"type": "object"}, {"type": "string"}]},
            "headers": {"type": "object", "additionalProperties": {"type": "string"}},
        },
        "required": [],
        "anyOf": [{"required": ["id"]}, {"required": ["method", "path"]}],
    },
    "B 去掉 anyOf / 全部可选": {
        "type": "object",
        "properties": {
            "id": {"type": "string", "description": "接口 id"},
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE"]},
            "path": {"type": "string"},
        },
        "required": [],
    },
    "C 极简：只留 id，且 required": {
        "type": "object",
        "properties": {"id": {"type": "string", "description": "接口 id"}},
        "required": ["id"],
    },
    "D 无 type 数组、无 anyOf、id 必填 + 可选 path/method": {
        "type": "object",
        "properties": {
            "id": {"type": "string", "description": "接口 id"},
            "path": {"type": "string", "description": "仅当没有 id 时使用"},
            "method": {"type": "string", "enum": ["GET", "POST"]},
        },
        "required": ["id"],
    },
}


def run(label, params):
    tool = {"type": "function", "function": {"name": "call_api", "description": "调用后端接口", "parameters": params}}
    body = {
        "model": "qwen3.5-4b",
        "messages": [
            {"role": "system", "content": SYS},
            {"role": "user", "content": "查一下影像任务 abc123 的处理进度"},
        ],
        "tools": [tool],
        "tool_choice": "auto",
        "max_tokens": 200,
        "temperature": 0,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    req = urllib.request.Request(BASE, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    data = json.load(urllib.request.urlopen(req, timeout=300))
    msg = data["choices"][0]["message"]
    calls = msg.get("tool_calls") or []
    print(f"\n===== {label} =====")
    print("finish:", data["choices"][0].get("finish_reason"), "calls:", len(calls))
    for tc in calls[:3]:
        print("  args=", tc["function"]["arguments"][:200])
    print("  content:", (msg.get("content") or "")[:150].replace("\n", " "))


for k, v in VARIANTS.items():
    try:
        run(k, v)
    except Exception as e:
        print(k, "ERROR", e)
