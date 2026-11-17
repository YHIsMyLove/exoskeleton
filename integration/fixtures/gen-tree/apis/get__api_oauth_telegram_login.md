# GET /api/oauth/telegram/login
Telegram登录

响应：200 成功；409 → success: boolean/code: string/message: string；429 → success: boolean/code: string/message: string

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/oauth/telegram/login' -H 'Authorization: Bearer $TOKEN'
