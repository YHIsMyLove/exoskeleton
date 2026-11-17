# POST /api/user/register
用户注册

请求体：username: string, password: string, email: string, verification_code: string, aff_code: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/register' -H 'Authorization: Bearer $TOKEN'
