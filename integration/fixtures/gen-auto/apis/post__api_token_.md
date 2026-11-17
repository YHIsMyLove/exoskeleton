# POST /api/token/
创建令牌

请求体：id: integer, user_id: integer, name: string, key: string, status: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/token/' -H 'Authorization: Bearer $TOKEN'
