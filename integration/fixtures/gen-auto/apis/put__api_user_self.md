# PUT /api/user/self
更新当前用户信息

请求体：username: string, display_name: string, password: string, original_password: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X PUT '/api/user/self' -H 'Authorization: Bearer $TOKEN'
