# gaea AI 平台 接口清单

下面这份 api-index.md 已包含本系统全部接口，直接在其中找，不要臆造。

只使用 api-index.md 中列出的接口 id。找不到匹配的，输出 NO_MATCH，不要编造 id。
调用 call_api 时必须传 id 参数。method 和 path 由服务端根据 id 自动确定，不要填。
path 里的 {xxx} 用 pathParams 填，例如 {"task_id": "abc123"}，漏传会直接报错。
