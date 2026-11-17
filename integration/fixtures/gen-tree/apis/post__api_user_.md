# POST /api/user/
创建用户

请求体：id: integer, username: string, display_name: string, role: integer, status: integer

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/user/' -H 'Authorization: Bearer $TOKEN'
