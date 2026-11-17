# PUT /api/redemption/
更新兑换码

请求体：id: integer, name: string, key: string, status: integer, quota: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X PUT '/api/redemption/' -H 'Authorization: Bearer $TOKEN'
