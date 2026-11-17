# GET /api/channel/
获取所有渠道

参数：
- p (query, integer, 可选)
- page_size (query, integer, 可选)
- id_sort (query, boolean, 可选)
- tag_mode (query, boolean, 可选)
- status (query, string, 可选)

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X GET '/api/channel/' -H 'Authorization: Bearer $TOKEN'
