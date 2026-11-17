# POST /api/user/auth/refresh
刷新面板登录

参数：
- X-Auth-Session (header, string, 可选) — 可选的预期登录会话 SID；冷启动时可省略

响应：200 成功；409 X-Auth-Sess…

鉴权：无

示例：curl -X POST '/api/user/auth/refresh'
