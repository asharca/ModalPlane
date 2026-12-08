# API v1

当前 API 使用 Better Auth 会话 Cookie。API Key 管理尚未迁入，不要假设 Authorization: Bearer 已支持。

Cookie 认证的写请求必须携带与 WEB_ORIGIN 一致的 Origin。浏览器由页面同源请求自动携带；手动客户端需要明确设置。

| 路由 | 职责 |
|---|---|
| GET /healthz | 进程存活 |
| GET /readyz | 数据库就绪（队列同在 PostgreSQL；不代表 Worker 在线或模型健康） |
| GET /api/config | 注册开关、上传限制、SSO 是否启用（`sso: { providerId, name } \| null`） |
| /api/auth/* | Better Auth 原生路由；SSO 回调为 `/api/auth/callback/sso` |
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

## 模型目录

`GET /api/v1/models` 返回 `{ items: PublicDeployment[] }`：

```json
{
  "id": "local-asr", "name": "本地语音转写", "operation": "audio.transcribe",
  "model": "whisper-large-v3", "revision": "2024-01", "locality": "local",
  "inputs": [{ "name": "audio", "label": "音频", "type": "asset", "required": true,
               "maxItems": 1, "mimeTypes": ["audio/wav", "audio/mpeg"], "maxBytes": 26214400 }],
  "outputs": ["text"], "supportsCancel": false,
  "parameterSchema": { "type": "object", "properties": { "language": { "type": "string" } } }
}
```

文字槽为 `{ "name", "label", "type": "text", "required", "maxChars" }`。`parameterSchema` 是 JSON Schema。适配器 ID、重放策略、服务地址与凭据环境变量名不会出现在响应中。

## 创建任务

请求头 Idempotency-Key 为客户端生成的 16–100 位 `[A-Za-z0-9_-]` 字符串（例如 UUID）：

```json
{
  "operation": "system.echo",
  "deploymentId": "demo-echo",
  "inputs": [{ "slot": "text", "type": "text", "text": "验证任务与资产链路" }],
  "parameters": { "delayMs": 300 }
}
```

新任务返回 202；重复同键同请求返回原任务和 200；同键不同请求返回 409。用户主动“再生成一次”应使用新幂等键，网络错误重发同一请求应保留旧键。

每个输入必须指定 `slot`。文件输入使用 `{ "slot": "audio", "type": "asset", "assetId": "UUID" }`，禁止文件系统路径、任意下载 URL、ownerId 或服务地址。输入有序；`maxItems > 1` 的资产槽可以出现多次，文字槽最多一次。`parameters` 按部署的参数 schema 校验并补默认值，未知参数被拒绝。

| 错误码 | HTTP | 含义 |
|---|---|---|
| OPERATION_NOT_SUPPORTED | 400 | operation 与部署不符 |
| INPUT_SLOT_UNKNOWN | 400 | 部署没有该输入槽 |
| INPUT_TYPE_MISMATCH | 400 | 文字/文件与槽类型不符 |
| INPUT_REQUIRED | 400 | 缺少必填槽 |
| TOO_MANY_INPUTS | 400 | 超过槽的 maxItems，或文字槽出现多次 |
| TEXT_LIMIT_EXCEEDED | 400 | 文字为空白或超过 maxChars |
| FILE_TYPE_NOT_SUPPORTED | 400 | 资产实际 MIME 不在槽的列表内 |
| MODEL_FILE_LIMIT_EXCEEDED | 400 | 资产超过槽的 maxBytes |
| ASSET_NOT_FOUND | 404 | 资产不存在、不属于当前账户或未 ready |
| MODEL_NOT_AVAILABLE | 404 | 部署未启用 |
| INVALID_REQUEST | 400 | 请求体或参数不符合 schema |
| IDEMPOTENCY_CONFLICT | 409 | 同键不同请求 |
| ACTIVE_TASK_LIMIT | 429 | 进行中任务达到上限 |

错误响应为 `{ "error": { "code": "..." } }`。

## 任务状态

`status` 为 queued / running / cancel_requested / succeeded / failed / canceled。`phase` 是更细的进度。远端已接受任务、等待其结果时，`status` 仍为 `running`，`phase` 为 `waiting_remote`；Worker 会按适配器给出的间隔继续查询。

平台升级到 pg-boss 队列时仍在执行中的旧任务会以 `errorCode: "TASK_PROTOCOL_RETIRED"` 失败，需要重新提交。其它任务错误码包括 `PROVIDER_EXECUTION_UNCERTAIN`（远端可能已执行，不自动重试）、`WORKER_FAILED_UNCERTAIN`（队列放弃了该作业）、`PROVIDER_REJECTED_REQUEST`、`PROVIDER_OUTPUT_TOO_LARGE`、`INVALID_ADAPTER_OUTPUT`。

结果结构为 `{ schemaVersion: 1, outputs: [...], warnings: [...] }`。产物 `kind` 为 text / json / document / image / audio / video，引用 assetId，不返回存储 key 或服务器绝对路径。文本预览最多 32,000 字符；完整内容通过下载接口获取。

当前前端使用 TanStack Query 轮询进度。SSE、HTTP Range 与分页事件时间线不在此版本范围。
