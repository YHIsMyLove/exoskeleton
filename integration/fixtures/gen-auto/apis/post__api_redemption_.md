# POST /api/redemption/
创建兑换码

请求体：id: integer, name: string, key: string, status: integer, quota: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/redemption/' -H 'Authorization: Bearer $TOKEN'
