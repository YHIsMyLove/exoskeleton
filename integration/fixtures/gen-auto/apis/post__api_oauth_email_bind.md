# POST /api/oauth/email/bind
绑定邮箱

请求体：email: string, code: string

响应：200 成功

鉴权：AccessToken1

示例：curl -X POST '/api/oauth/email/bind' -H 'Authorization: Bearer $TOKEN'
