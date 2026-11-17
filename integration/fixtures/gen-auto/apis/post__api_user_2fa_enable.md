# POST /api/user/2fa/enable
启用2FA

请求体：code: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/2fa/enable' -H 'Authorization: Bearer $TOKEN'
