# 直接对模型服务做对照实验：同一套 call_api schema，thinking on/off 各跑一次
import json, os, urllib.request, sys

BASE = os.environ.get("QWEN_BASE_URL", "http://127.0.0.1:8090/v1") + "/chat/completions"

TOOL = {
    "type": "function",
    "function": {
        "name": "call_api",
        "description": "调用后端 REST 接口。优先传 api-index 里的 id；没有 id 时用 path + method 直接调。",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "api-index.md 里列出的接口 id"},
                "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE"]},
                "path": {"type": "string", "description": "接口相对路径，以 / 开头"},
                "query": {"type": "object", "additionalProperties": {"type": ["string", "number", "boolean"]}},
                "body": {"anyOf": [{"type": "object"}, {"type": "string"}]},
                "headers": {"type": "object", "additionalProperties": {"type": "string"}},
            },
            "required": [],
            "anyOf": [{"required": ["id"]}, {"required": ["method", "path"]}],
        },
    },
}

INDEX = """- [proxy_tasks_operation_ImageTaskStatusQuery] GET /gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/{task_id} — 影像图像任务进度查询 — 必填：task_id
- [proxy_tasks_operation_ImageTaskCancel] POST /gaeaAI/AI/tasks/operation/ImageTaskCancel/{task_id} — 影像图像任务取消 — 必填：task_id
- [proxy_tasks_operation_OfflineVideoTaskStatusQuery] GET /gaeaAI/AI/tasks/operation/OfflineVideoTaskStatusQuery/{task_id} — 离线视频任务进度查询 — 必填：task_id
"""

SYS = f"""你是一个接口调用助手。下面是系统全部可用接口清单，只能使用其中的 id，找不到就输出 NO_MATCH，禁止编造 id。

{INDEX}

调用接口时调用 call_api 工具，把清单里的 id 传给 id 参数。"""


def run(label, thinking, stream=False):
    body = {
        "model": "qwen3.5-4b",
        "messages": [
            {"role": "system", "content": SYS},
            {"role": "user", "content": "查一下影像任务 abc123 的处理进度"},
        ],
        "tools": [TOOL],
        "tool_choice": "auto",
        "max_tokens": 512,
        "temperature": 0,
    }
    if thinking is False:
        body["chat_template_kwargs"] = {"enable_thinking": False}
    req = urllib.request.Request(BASE, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    data = json.load(urllib.request.urlopen(req, timeout=300))
    msg = data["choices"][0]["message"]
    print(f"\n===== {label} =====")
    print("finish:", data["choices"][0].get("finish_reason"), "| reasoning_chars:", len(msg.get("reasoning_content") or ""))
    print("content:", (msg.get("content") or "")[:300])
    for tc in msg.get("tool_calls") or []:
        print("tool_call:", tc["function"]["name"], "args=", tc["function"]["arguments"][:300])


run("thinking=on（默认）", True)
run("chat_template_kwargs.enable_thinking=false", False)
