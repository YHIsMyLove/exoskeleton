# GET /api/oauth/discord
Discord OAuth登录

参数：
- code (query, string, 可选)

响应：200 成功；409 → success: boolean/code: string/message: string；429 → success: boolean/code: string/message: string

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/oauth/discord' -H 'Authorization: Bearer $TOKEN'
