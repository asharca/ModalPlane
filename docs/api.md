# API v1

当前 API 使用 Better Auth 会话 Cookie。Cookie 认证的写请求（`POST` / `PUT` / `DELETE`）必须携带与 `WEB_ORIGIN` 一致的 `Origin`。

## 公开与用户接口

| 路由 | 职责 |
|---|---|
| `GET /healthz` | 进程存活 |
| `GET /readyz` | 数据库就绪 |
| `GET /api/config` | 注册开关、上传限制、SSO 配置 |
| `/api/auth/*` | Better Auth 登录、注册与 OIDC SSO 回调 |
| `GET /api/v1/me` | 当前用户信息、角色（`user` / `admin`）与实时配额 |
| `GET /api/v1/models` | 合并静态配置与数据库后的已启用 `PublicDeployment` 目录 |
| `POST /api/v1/uploads` | 申请单次上传，返回 `asset` 与 `uploadUrl` |
| `PUT /api/v1/uploads/:id/content` | 流式二进制上传与魔数检测 |
| `GET /api/v1/assets` | 查询本人资产（支持 `limit`, `offset`, `kind`, `q`），返回 `{ items, total, limit, offset }` |
| `GET /api/v1/assets/:id/download` | 鉴权下载与流式预览（支持 `Range` 206/416 与 `?download=1`） |
| `DELETE /api/v1/assets/:id` | 删除未被任务引用且非上传中的资产 |
| `POST /api/v1/tasks` | 幂等创建多模态任务（需 `Idempotency-Key`） |
| `GET /api/v1/tasks` | 查询本人任务（支持 `limit`, `offset`, `status`, `operation`, `q`），返回 `{ items, total, limit, offset }` |
| `GET /api/v1/tasks/:id` | 任务详情（含解析后的 `inputs`、`parameters`、`result`） |
| `POST /api/v1/tasks/:id/cancel` | 取消排队任务或合作式取消运行中任务 |
| `DELETE /api/v1/tasks/:id` | 删除已处于终态的任务记录（保留资产库产物；活跃任务返回 409 `TASK_ACTIVE`） |
| `GET /api/v1/tasks/:id/events` | 任务状态事件时间线（最多 200 条） |

## 管理员模型管理接口（需 `role === "admin"`）

非管理员调用返回 `403 FORBIDDEN`。所有接口均不返回明文 API 密钥。

| 路由 | 职责 |
|---|---|
| `GET /api/v1/admin/adapters` | 列出所有可用（非 demo）适配器描述及 JSON 参数 schema |
| `GET /api/v1/admin/connections` | 列出数据库保存的服务连接（仅含 `apiKeyConfigured` 布尔标记） |
| `PUT /api/v1/admin/connections/:id` | 新增或更新连接；`apiKey` 经 AES-256-GCM 加密保存；`clearApiKey: true` 清除密钥 |
| `DELETE /api/v1/admin/connections/:id` | 删除未被部署引用的连接（引用中返回 409 `CONNECTION_IN_USE`） |
| `POST /api/v1/admin/connections/:id/test` | 服务端安全连通性探测（不透传响应体，禁止重定向） |
| `GET /api/v1/admin/deployments` | 列出数据库与静态配置文件/Demo 部署 |
| `PUT /api/v1/admin/deployments/:id` | 新增或更新数据库部署，按适配器校验输入槽收窄配置；禁止覆盖保留/静态 ID |
| `DELETE /api/v1/admin/deployments/:id` | 删除数据库部署 |

## 错误码补充

除已有输入/配额错误码外，新增：
- `FORBIDDEN` (403)：非管理员访问管理接口；
- `TASK_ACTIVE` (409)：尝试删除非终态任务；
- `CONNECTION_IN_USE` (409)：连接仍被部署引用；
- `DEPLOYMENT_ID_RESERVED` (409)：尝试修改系统保留或静态配置文件部署 ID；
- 适配器执行失败码：`PROVIDER_TASK_FAILED`、`PROVIDER_NOT_CONFIGURED`、`PROVIDER_CREDENTIAL_MISSING`、`PROVIDER_DID_NOT_RETURN_WAV`、`PROVIDER_DID_NOT_RETURN_MP3`、`PROVIDER_DID_NOT_RETURN_IMAGE`、`PROVIDER_DID_NOT_RETURN_VIDEO`、`FFMPEG_FAILED`。
