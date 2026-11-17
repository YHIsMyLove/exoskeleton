# POST /api/channel/fetch_models
获取模型列表

请求体：base_url: string, type: integer, key: string, channel_id: integer, advanced_custom: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/channel/fetch_models' -H 'Authorization: Bearer $TOKEN'
