# POST /api/oauth/state
生成OAuth State

请求体：provider: string, intent: string, aff: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/oauth/state' -H 'Authorization: Bearer $TOKEN'
