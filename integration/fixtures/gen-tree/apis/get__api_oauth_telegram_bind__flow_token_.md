# GET /api/oauth/telegram/bind/{flow_token}
完成 Telegram 绑定

参数：
- flow_token (path, string, 必填)

响应：302 重定向到 /oauth…

鉴权：无

示例：curl -X GET '/api/oauth/telegram/bind/{flow_token}'
