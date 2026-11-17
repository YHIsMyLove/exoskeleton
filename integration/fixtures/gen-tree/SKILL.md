# 后台管理接口 接口导航

读接口前必须按顺序读，禁止跳步、禁止凭记忆猜 path。

1. 读 index.md 找域
   域很多时 index 会分页，按页尾的「下一页」继续读
2. 读 domains/<domain>.md 找接口编号
3. 读 apis/<id>.md 拿参数
4. 调用 call_api 时必须传 id 参数；method 和 path 由服务端根据 id 自动确定，不要填
   path 里的 {xxx} 用 pathParams 填，漏传会直接报错

一个接口都不确定时，输出 NO_MATCH，不要编造。
