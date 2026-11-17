# POST /api/user/login
用户登录

请求体：username: string, password: string

响应：200 成功；409 → success: boolean/code: string/message: string；429 → success: boolean/code: string/message: string

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/login' -H 'Authorization: Bearer $TOKEN'
