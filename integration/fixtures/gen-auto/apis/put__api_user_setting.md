# PUT /api/user/setting
更新用户设置

请求体：notify_type: string, quota_warning_threshold: number, webhook_url: string, notification_email: string

响应：200 成功

鉴权：Combination343/Combination1243

示例：curl -X PUT '/api/user/setting' -H 'Authorization: Bearer $TOKEN'
