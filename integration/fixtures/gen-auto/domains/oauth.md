# oauth（11 个接口）
> 什么时候进这里：GitHub OAuth登录；Discord OAuth登录；OIDC登录
- [get__api_oauth_github] GET /api/oauth/github — GitHub OAuth登录
- [get__api_oauth_discord] GET /api/oauth/discord — Discord OAuth登录
- [get__api_oauth_oidc] GET /api/oauth/oidc — OIDC登录
- [get__api_oauth_linuxdo] GET /api/oauth/linuxdo — LinuxDO OAuth登录
- [post__api_oauth_state] POST /api/oauth/state — 生成OAuth State
- [get__api_oauth_wechat] GET /api/oauth/wechat — 微信OAuth登录
- [post__api_oauth_wechat_bind] POST /api/oauth/wechat/bind — 绑定微信
- [post__api_oauth_email_bind] POST /api/oauth/email/bind — 绑定邮箱
- [get__api_oauth_telegram_login] GET /api/oauth/telegram/login — Telegram登录
- [post__api_oauth_telegram_bind_start] POST /api/oauth/telegram/bind/start — 创建 Telegram 绑定流程
- [get__api_oauth_telegram_bind__flow_token_] GET /api/oauth/telegram/bind/{flow_token} — 完成 Telegram 绑定
