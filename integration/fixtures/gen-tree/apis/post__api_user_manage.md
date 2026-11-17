# POST /api/user/manage
管理用户状态

请求体：id: integer, action: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/manage' -H 'Authorization: Bearer $TOKEN'
