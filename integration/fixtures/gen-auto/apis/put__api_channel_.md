# PUT /api/channel/
更新渠道

请求体：id: integer, name: string, type: integer, status: integer, models: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X PUT '/api/channel/' -H 'Authorization: Bearer $TOKEN'
