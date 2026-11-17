# GET /api/user/search
搜索用户

参数：
- keyword (query, string, 可选)
- group (query, string, 可选)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/user/search' -H 'Authorization: Bearer $TOKEN'
