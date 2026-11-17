# POST /api/user/auth/logout
撤销当前登录会话

参数：
- X-Auth-Session (header, string, 可选) — 可选的预期登录会话 SID

响应：200 成功

鉴权：无

示例：curl -X POST '/api/user/auth/logout'
