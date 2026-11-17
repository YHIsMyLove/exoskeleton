# GET /api/verification
发送邮箱验证码

参数：
- email (query, string, 必填)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/verification' -H 'Authorization: Bearer $TOKEN'
