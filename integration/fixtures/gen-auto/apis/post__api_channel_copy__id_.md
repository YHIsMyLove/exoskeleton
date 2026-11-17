# POST /api/channel/copy/{id}
复制渠道

参数：
- id (path, integer, 必填)
- suffix (query, string, 可选)
- reset_balance (query, boolean, 可选)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/channel/copy/{id}' -H 'Authorization: Bearer $TOKEN'
