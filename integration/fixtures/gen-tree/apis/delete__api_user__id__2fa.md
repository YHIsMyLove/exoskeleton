# DELETE /api/user/{id}/2fa
管理员禁用用户2FA

参数：
- id (path, integer, 必填)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X DELETE '/api/user/{id}/2fa' -H 'Authorization: Bearer $TOKEN'
