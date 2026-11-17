# DELETE /api/user/{id}/reset_passkey
管理员重置用户Passkey

参数：
- id (path, integer, 必填)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X DELETE '/api/user/{id}/reset_passkey' -H 'Authorization: Bearer $TOKEN'
