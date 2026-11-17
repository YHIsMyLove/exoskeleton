import json

rows = [json.loads(l) for l in open("logs/model-requests.jsonl", encoding="utf-8") if "toolNames" in l]
r = rows[-1]
print("toolNames:", r["toolNames"])
tools = r.get("toolsFull") or []
t = [x for x in tools if x["function"]["name"] == "exo_call_api"]
if t:
    print(json.dumps(t[0]["function"]["parameters"], ensure_ascii=False))
    print("schema 含 anyOf:", "anyOf" in json.dumps(t))
    print("schema 含 type 数组:", '"type": [' in json.dumps(t) or '"type":[' in json.dumps(t))
