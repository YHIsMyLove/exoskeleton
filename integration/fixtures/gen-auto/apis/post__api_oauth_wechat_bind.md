# POST /api/oauth/wechat/bind
绑定微信

请求体：code: string

响应：200 成功

鉴权：AccessToken1

示例：curl -X POST '/api/oauth/wechat/bind' -H 'Authorization: Bearer $TOKEN'
