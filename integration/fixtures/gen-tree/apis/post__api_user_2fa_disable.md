# POST /api/user/2fa/disable
禁用2FA

请求体：code: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/2fa/disable' -H 'Authorization: Bearer $TOKEN'
