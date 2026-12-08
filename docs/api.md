# API v1

当前 API 使用 Better Auth 会话 Cookie。API Key 管理尚未迁入，不要假设 Authorization: Bearer 已支持。

Cookie 认证的写请求必须携带与 WEB_ORIGIN 一致的 Origin。浏览器由页面同源请求自动携带；手动客户端需要明确设置。

| 路由 | 职责 |
|---|---|
| GET /healthz | 进程存活 |
| GET /readyz | 数据库就绪（不代表队列或所有模型健康） |
| GET /api/config | 注册开关、上传限制 |
| /api/auth/* | Better Auth 原生路由 |
| GET /api/v1/models | 非敏感的已启用能力目录 |
| POST /api/v1/uploads | 申请单次上传，返回 asset 和相对 uploadUrl |
| PUT uploadUrl | 流式二进制上传；成功后资产变为 ready |
| GET /api/v1/assets?limit=25&offset=0 | 账户自己的资产 |
| GET /api/v1/assets/:id/download | 鉴权下载 |
| DELETE /api/v1/assets/:id | 仅删除未被任务引用且未处于 uploading 的资产 |
| POST /api/v1/tasks | 校验并创建任务；必须有 Idempotency-Key |
| GET /api/v1/tasks?limit=25&offset=0 | 当前账户任务 |
| GET /api/v1/tasks/:id | 状态、来源和产物 |
| POST /api/v1/tasks/:id/cancel | 支持时取消或请求取消 |
| GET /api/v1/tasks/:id/events | 最多 200 条事件（JSON，不是 SSE） |

创建任务示例（请求头 Idempotency-Key 为客户端生成的 UUID）：

```json
{
  "operation": "system.echo",
  "deploymentId": "demo-echo",
  "inputs": [{ "type": "text", "text": "验证任务与资产链路" }],
  "parameters": { "delayMs": 300 }
}
```

新任务返回 202；重复同键同请求返回原任务和 200；同键不同请求返回 409。用户主动“再生成一次”应使用新幂等键，网络错误重发同一请求应保留旧键。

文件输入使用 `{ "type": "asset", "assetId": "UUID" }`，禁止文件系统路径、任意下载 URL、ownerId 或服务地址。

结果结构为 `{ schemaVersion: 1, outputs: [...], warnings: [...] }`。产物引用 assetId，不返回存储 key 或服务器绝对路径。文本预览最多 32,000 字符；完整内容通过下载接口获取。

当前前端使用 TanStack Query 轮询进度。SSE、HTTP Range 与分页事件时间线不在此版本范围。
