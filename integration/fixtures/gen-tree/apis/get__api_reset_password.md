# GET /api/reset_password
发送密码重置邮件

参数：
- email (query, string, 必填)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/reset_password' -H 'Authorization: Bearer $TOKEN'
