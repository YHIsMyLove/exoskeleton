# PUT /api/channel/tag
编辑标签渠道

请求体：tag: string, new_tag: string, priority: integer, weight: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X PUT '/api/channel/tag' -H 'Authorization: Bearer $TOKEN'
