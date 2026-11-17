# POST /api/user/sessions/revoke-others
撤销其他登录会话

响应：200 成功

鉴权：AccessToken1

示例：curl -X POST '/api/user/sessions/revoke-others' -H 'Authorization: Bearer $TOKEN'
