# POST /api/channel/multi_key/manage
管理多密钥

请求体：channel_id: integer, action: string, key_index: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/channel/multi_key/manage' -H 'Authorization: Bearer $TOKEN'
