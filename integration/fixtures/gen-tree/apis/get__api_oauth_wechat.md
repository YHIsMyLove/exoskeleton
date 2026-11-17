# GET /api/oauth/wechat
微信OAuth登录

响应：200 成功；409 → success: boolean/code: string/message: string；429 → success: boolean/code: string/message: string

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/oauth/wechat' -H 'Authorization: Bearer $TOKEN'
