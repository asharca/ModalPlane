# API v1 与交互式文档

ModalPlane 提供基于 **OpenAPI 3.1.0** 的中英双语接口规范与交互式文档（Scalar）：

- **API 密钥（Bearer Token，`/keys`）**：生成 `mp_` 密钥后同时可用于 REST `/api/v1/*` 与 Streamable HTTP MCP `/mcp` 端点。
- **交互式文档页**：`GET /docs`（支持 `?lang=zh` / `?lang=en`，默认简体中文）
- **OpenAPI JSON**：`GET /api/openapi`（支持 `?lang=zh` / `?lang=en`）
- **MCP 端点**：`POST /mcp`（无状态 Streamable HTTP，见下方 MCP 工具列表）

## 认证方式

1. **API 密钥（Bearer Token，推荐程序/脚本/MCP 客户端调用）**：在网页端「API 密钥」（`/keys`）生成 `mp_` 密钥，通过 `Authorization: Bearer mp_...` 调用 `/api/v1/*` 与 `/mcp` 接口（无需浏览器 `Origin`）。API 密钥不可调用 `/api/v1/api-keys` 和 `/api/v1/admin/*`。
2. **Better Auth 会话 Cookie**：Cookie 认证的写请求（`POST` / `PUT` / `DELETE`）必须携带与 `WEB_ORIGIN` 一致的 `Origin`。

## MCP（Model Context Protocol）服务端

在 `/mcp` 提供无状态 Streamable HTTP MCP 服务（基于 `@modelcontextprotocol/sdk`），强制要求 `Authorization: Bearer mp_...` API 密钥认证（仅限当前用户配额与私有资产作用域，不开放管理或密钥管理能力）：

- **客户端配置示例**：
  ```json
  {
    "mcpServers": {
      "modalplane": {
        "url": "https://你的域名/mcp",
        "headers": {
          "Authorization": "Bearer mp_你的密钥"
        }
      }
    }
  }
  ```
- **提供的工具（12 个）**：
  - `get_account_info`：查询当前账号信息与实时任务/存储配额；
  - `list_models`：查询已启用模型部署及输入槽位/参数 Schema（支持按 `operation` 过滤）；
  - `create_upload_slot`：申请大文件带外上传槽位（支持完整 `MAX_UPLOAD_BYTES` 上限），返回 5 分钟一次性 `presignedUploadUrl` 供客户端直接 HTTP `PUT` 原始二进制流（无需暴露 API 密钥给子下载/上传工具）；
  - `upload_asset`：小文件（≤ 16 MiB `contentBase64`）或纯文本 UTF-8 `textContent`（`.txt`/`.md`/`.json`）直接上传私有资产；
  - `list_assets`：分页查询本人资产（支持 `kind` 与文件名关键词 `q`）；
  - `read_asset`：读取本人就绪资产——文本/JSON 返回 UTF-8 内容（支持截断上限），4 MiB 以内图片/音频返回 MCP 原生 `image`/`audio` 内容块，大文件/PDF/视频返回元数据，并统一附带 `/api/v1/assets/{id}/download` 与 5 分钟有效 `presignedDownloadUrl`；
  - `delete_asset`：删除未被任务引用的本人资产；
  - `submit_task`：提交多模态任务（支持 `waitSeconds` 0–55 秒同步等待终态）；
  - `list_tasks`：分页查询本人任务（支持 `status`、`operation`、`q`）；
  - `get_task`：查询任务详情与可选事件时间线（支持 `waitSeconds` 0–55 秒等待）；
  - `cancel_task`：取消排队中或运行中的本人任务；
  - `delete_task`：删除终态任务记录。
- **只读资源（2 个）**：`modalplane://models`、`modalplane://account`。

## 零依赖 CLI（`packages/cli/modalplane.mjs`）

提供纯 Node 22+ 命令行工具（无第三方依赖），直接通过 `MODALPLANE_BASE_URL` 与 `MODALPLANE_API_KEY` 完成本地大文件流式上传、任务执行、分片读取与产物落盘：

```bash
node packages/cli/modalplane.mjs models --json
node packages/cli/modalplane.mjs run document.parse --file document=./report.pdf --save-dir ./out --json
node packages/cli/modalplane.mjs read <assetId> --offset 0 --max-length 12000 --json
```

## 公开与用户接口

| 路由 | 职责 |
|---|---|
| `GET /healthz` | 进程存活 |
| `GET /readyz` | 数据库就绪 |
| `GET /docs` | Scalar 交互式 API 文档（公开） |
| `GET /api/openapi` | 中英双语 OpenAPI 3.1.0 JSON（公开） |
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
| `GET /api/v1/api-keys` | 列出当前账户的 API 密钥摘要（仅网页会话） |
| `POST /api/v1/api-keys` | 生成新的 `mp_` API 密钥，返回一次性明文（仅网页会话） |
| `DELETE /api/v1/api-keys/:id` | 吊销并删除指定 API 密钥（仅网页会话） |
| `POST /api/v1/stream/tts` | 流式语音合成（默认 SSE `meta`/`segment`/`audio`/`done`；`format: "binary"` 返回原始 `audio/pcm`/`audio/mpeg`/`audio/wav` 流） |
| `POST /api/v1/stream/asr` | 流式语音转写（`multipart/form-data` 上传，长单声道 16-bit WAV 自动按 `chunkSeconds` 分片 SSE 返回；`funasr.stream` 透传原生 2pass） |
| `WS /api/v1/ws/tts` | WebSocket 双向流式 TTS（`start` → 增量 `text` / `flush` / `cancel` / `end`，下行 JSON 元数据与原始二进制音频帧；禁止查询参数传密钥） |
| `WS /api/v1/ws/asr` | WebSocket 实时流式 ASR（`start` → PCM16 二进制音频帧 → `commit` / `end`，支持服务端 VAD 智能断句与原生 `funasr.stream` 2pass） |

## 管理员模型管理接口（需 `role === "admin"`）

非管理员调用返回 `403 FORBIDDEN`。所有接口均不返回明文 API 密钥。

| 路由 | 职责 |
|---|---|
| `GET /api/v1/admin/adapters` | 列出所有可用（非 demo）适配器描述及 JSON 参数 schema |
| `GET /api/v1/admin/connections` | 列出数据库保存的服务连接（仅含 `apiKeyConfigured` 布尔标记） |
| `PUT /api/v1/admin/connections/:id` | 新增或更新连接；`apiKey` 经 AES-256-GCM 加密保存；`clearApiKey: true` 清除密钥 |
| `DELETE /api/v1/admin/connections/:id` | 删除未被部署引用的连接（引用中返回 409 `CONNECTION_IN_USE`） |
| `POST /api/v1/admin/connections/:id/test` | 服务端安全连通性探测（兼容 OpenAI / Anthropic / Gemini 鉴权头，不透传响应体，禁止重定向） |
| `POST /api/v1/admin/connections/:id/discover` | 探测指定连接上游 `/models` 列表并返回可导入的能力候选 |
| `GET /api/v1/admin/deployments` | 列出数据库与静态配置文件/Demo 部署 |
| `PUT /api/v1/admin/deployments/:id` | 新增或更新数据库部署，按适配器校验输入槽收窄配置；禁止覆盖保留/静态 ID |
| `POST /api/v1/admin/deployments/batch` | 在单事务内校验并批量新增或更新数据库部署（最多 100 项） |
| `DELETE /api/v1/admin/deployments/:id` | 删除数据库部署 |
| `POST /api/v1/admin/oauth-import/start` | 发起 Sub2API 兼容的 OAuth 2.1（DCR + S256 PKCE）授权流程 |
| `POST /api/v1/admin/oauth-import/exchange` | 兑换授权码并探测 MCP 工具权限与可用分组（令牌加密存于 `HttpOnly` Cookie） |
| `GET /api/v1/admin/oauth-import/session` | 检查/刷新当前平台授权会话并返回最新分组列表 |
| `POST /api/v1/admin/oauth-import/provision-group` | 通过 MCP 为选定分组签发专用 API 密钥（仅服务端加密入库）并发现候选模型 |
| `POST /api/v1/admin/oauth-import/disconnect` | 尽力撤销远端令牌并清除本地加密授权 Cookie |

## 错误码补充

除已有输入/配额错误码外，新增：
- `FORBIDDEN` (403)：非管理员访问管理接口，或使用 API 密钥访问仅限会话的接口；
- `TASK_ACTIVE` (409)：尝试删除非终态任务；
- `API_KEY_LIMIT_REACHED` (409)：用户 API 密钥数量达到上限；
- `CONNECTION_IN_USE` (409)：连接仍被部署引用；
- `DEPLOYMENT_ID_RESERVED` (409)：尝试修改系统保留或静态配置文件部署 ID；
- `OAUTH_DISCOVERY_FAILED` / `OAUTH_EXCHANGE_FAILED` / `MODEL_DISCOVERY_FAILED` / `UPSTREAM_MCP_FAILED` (502)：上游 OAuth 发现、授权码兑换、模型发现或 MCP 调用失败；
- `OAUTH_STATE_INVALID` (400)、`OAUTH_SESSION_EXPIRED` (401)、`OAUTH_READ_ONLY_CONSENT` (403)：OAuth 授权状态无效、会话过期或仅授予只读权限；
- `STREAMING_NOT_SUPPORTED` (400)、`RATE_LIMIT_EXCEEDED` (429)：所选模型未声明流式能力，或请求/并发流超过上限；
- 适配器执行失败码：`PROVIDER_TASK_FAILED`、`PROVIDER_NOT_CONFIGURED`、`PROVIDER_CREDENTIAL_MISSING`、`PROVIDER_DID_NOT_RETURN_WAV`、`PROVIDER_DID_NOT_RETURN_MP3`、`PROVIDER_DID_NOT_RETURN_IMAGE`、`PROVIDER_DID_NOT_RETURN_VIDEO`、`FFMPEG_FAILED`。
