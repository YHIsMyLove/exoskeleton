# POST /api/user/reset
重置密码

请求体：email: string, token: string, password: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/reset' -H 'Authorization: Bearer $TOKEN'
