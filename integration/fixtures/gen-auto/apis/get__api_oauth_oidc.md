# GET /api/oauth/oidc
OIDC登录

响应：200 成功；409 → success: boolean/code: string/message: string；429 → success: boolean/code: string/message: string

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/oauth/oidc' -H 'Authorization: Bearer $TOKEN'
