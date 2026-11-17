# POST /api/user/login/2fa
两步验证登录

请求体：code: string, flow_token: string

响应：200 成功；409 → success: boolean/code: string/message: string；429 → success: boolean/code: string/message: string

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/login/2fa' -H 'Authorization: Bearer $TOKEN'
