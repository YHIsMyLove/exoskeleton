# DELETE /api/user/sessions/{sid}
撤销指定登录会话

参数：
- sid (path, string, 必填)

响应：200 成功

鉴权：AccessToken1

示例：curl -X DELETE '/api/user/sessions/{sid}' -H 'Authorization: Bearer $TOKEN'
