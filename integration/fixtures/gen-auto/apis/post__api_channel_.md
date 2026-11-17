# POST /api/channel/
添加渠道

请求体：mode: string, channel: object

响应：200 → success: boolean/message: string/data: object

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/channel/' -H 'Authorization: Bearer $TOKEN'
