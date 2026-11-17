# POST /api/system-task/log-cleanup
创建日志清理任务

参数：
- target_timestamp (query, integer, 必填)

响应：200 成功创建任务或返回参数…

鉴权：Combination343/Combination1243

示例：curl -X POST '/api/system-task/log-cleanup' -H 'Authorization: Bearer $TOKEN'
