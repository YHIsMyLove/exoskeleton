# PUT /api/token/
更新令牌

请求体：id: integer, user_id: integer, name: string, key: string, status: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X PUT '/api/token/' -H 'Authorization: Bearer $TOKEN'
