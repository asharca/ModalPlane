# 架构与边界

## 核心设计原则

1. **能力即数据**：所有多模态能力由 `@modalplane/adapters/descriptors` 以 Zod schema 声明，涵盖默认 `operation`、具名输入槽（`text` / `asset`）、输出产物类型（`text` / `json` / `document` / `image` / `audio` / `video`）、参数 schema、是否可重放（`replaySafe`）与是否支持执行中取消（`supportsCancel`）。
2. **UI 与协议无品牌分支**：前端工作台、任务详情和模型目录仅依据 `PublicDeployment` 数据渲染输入槽、参数表单与结果视图。
3. **凭据与端点服务端隔离**：服务地址、环境变量名与加密 API 密钥永不下发到 `PublicDeployment` 或任务创建请求。

## 混合模型目录（数据库 + 静态配置）

- **静态配置**：`config/models.local.json`（env 引用密钥）与可选 `ENABLE_DEMO_ADAPTER=true` 注入的 `demo-echo`。
- **数据库管理配置**：管理员通过 `/api/v1/admin/connections` 和 `/api/v1/admin/deployments` 在线维护 `model_connections` 与 `model_deployments` 表；连接密钥使用 `HKDF(BETTER_AUTH_SECRET)` 派生的 AES-256-GCM 密钥加密存储（绑定 `connectionId` AAD）。
- **合并规则**：API 在 `GET /api/v1/models` 和 `POST /api/v1/tasks` 时合并静态目录与数据库中已启用的连接/部署，并将完整 `Deployment` 快照冻结写入 `tasks.deployment_snapshot`，确保任务执行过程中即使修改或删除配置，进行中的任务依然隔离稳定。

## 异步远端任务与适配器执行

```ts
interface ModelAdapter {
  start(deployment, inputs, parameters, context): Promise<AdapterStep>;
  resume?(deployment, handle, context): Promise<AdapterStep>;
  cancel?(deployment, handle): Promise<void>;
}
```

- **流式资产输入与产物发射**：输入资产通过 `open()` 按流读取；产物通过 `context.emit({ kind, filename, mimeType, body })` 流式落盘并返回 `{ assetId }`，在任务成功提交事务前对外不可见。单任务最多发射 64 个产物（支持多图文档解析）。
- **真实远端异步路径**：`mineru.v2` 与 `openai-compatible.video-generate` 在 `start()` 提交远端作业并校验同源回调 URL 后返回 `{ state: "waiting", handle, pollAfterSeconds }`，由 Worker 持久化 `tasks.remote_handle` 并通过 `pg-boss` 延迟投递后续作业调用 `resume()` 轮询与收集结果。
- **混合协议与本地专有服务适配**：支持 OpenAI 兼容协议（`Authorization: Bearer`）、Anthropic 原生 `/v1/messages`（`x-api-key`）、Google Gemini 原生 `/v1beta/models/{model}:generateContent`（`x-goog-api-key`，覆盖文本/图像/音频/视频理解与原生生图）；`funasr.batch` 对接 FunASR `/transcribe` 表单接口，`funasr.stream` 对接 FunASR 原生 WebSocket（`2pass` / `online` / `offline`）接口，`cosyvoice.preset` 对接 CosyVoice 3 `/inference_preset_stream` 与 `/inference_zero_shot_stream`（覆盖预置音色、零样本克隆、风格指令与跨语种模式、长文本自动分句及 16-bit 对齐拼接），`breeze.tts` 对接 Breeze-TTS 2 `/v1/audio/speech`（覆盖 Voice Design / Clone / Direction、单/双分支 CFG 与全量采样参数）；推理模型在正文为空而仅返回思考内容时附带告警返回思考文本。
- **实时流式语音（SSE & WebSocket）**：适配器通过 `streaming: ["sse", "ws"]` 声明流式能力；`POST /api/v1/stream/tts` 支持 SSE 与原始二进制流实时输出，`POST /api/v1/stream/asr` 支持长 WAV 自动分片 SSE 转写与 `funasr.stream` 原生透传；`WS /api/v1/ws/tts` 提供增量分句排队合成与 `flush`/`cancel` 控制，`WS /api/v1/ws/asr` 同时兼容服务端 RMS 能量 VAD 智能断句（支持 pre-roll 与非重叠 interim 转写）与 `funasr.stream` 原生 2pass 实时透传。所有流式会话与 Better Auth 共享鉴权及每用户并发上限。
- **平台 OAuth 2.1 + MCP 授权导入**：管理员可在 `/admin/models` 发起 Sub2API 兼容的 OAuth 2.1（RFC 8414 + RFC 7591 DCR + S256 PKCE）授权，服务端将瞬态授权与会话令牌封存于绑定 `ownerId` AAD 的 AES-256-GCM `HttpOnly` Cookie，经 `/api/v1/mcp` 读取分组并自动签发分组专用 API 密钥入库，再调用各协议 `/models` 接口批量发现与原子导入部署。
- **视频抽帧隔离**：`openai-compatible.video-frames` 使用节点 `node:child_process` 调用受限白名单的 `ffprobe` / `ffmpeg`（`-protocol_whitelist file,pipe -format_whitelist mov,matroska -an`）在临时目录抽样最多 16 帧 JPEG 并始终在 `finally` 清理临时文件。
- **超时上传清理**：Worker 启动及每 30 分钟运行 `cleanupStaleUploads`，将超过 2 小时的 `pending`/`uploading` 资产标为 `rejected` 并清除孤儿文件与 `.part` 临时文件。

## 安全与下载范围支持

- **个人与管理员双侧边栏及权限边界**：个人端接口（`/api/v1/tasks*`、`/api/v1/assets*`、`/api/v1/api-keys*`、`/mcp`、`/api/v1/stream/*`、`/api/v1/ws/*`）始终强制按当前用户 `ownerId` 隔离；全站任务、资产、用户与模型管理接口一律挂载于 `/api/v1/admin/*`，仅限 `authType === "session" && ownerRole === "admin"` 访问（API 密钥与普通用户一律返回 `403`）。前端为管理员提供独立的管理后台侧边栏（`/admin/*`），个人侧边栏保持纯净不混入管理导航。
- **三级配额与无限配额**：支持按「单用户覆盖（`user_quotas`）> 全局默认覆盖（`quota_defaults`）> 环境变量默认（`env.MAX_*`）」三级解析活跃任务/并发流、资产数量、存储空间与单文件上传/产物上限；数据库以 `NULL` 表示沿用上级、`0` 表示无限、`> 0` 表示显式上限，对外有效配额以 `null` 表示无限。
- `GET /api/v1/assets/:id/download`（个人）与 `GET /api/v1/admin/assets/:id/download`（管理员）共享 `serveAssetDownload`，支持 `Accept-Ranges: bytes` 与单段 `Range`（返回 `206 Partial Content` 或 `416`），满足浏览器音视频播放器自由拖拽。
- 仅对经魔数验证的安全光栅图片（PNG/JPEG/WebP/GIF/BMP）、音视频和 PDF 在非 `?download=1` 时返回 `inline`，其余或显式 `?download=1` 一律 `attachment` 并始终附带 `X-Content-Type-Options: nosniff`。Markdown 输出通过 `react-markdown` 安全渲染，不执行上游 HTML。

## 数据迁移约定

- `0000_initial.sql`：基础认证、资产与任务表。
- `0001_pg_boss_remote_jobs.sql`：移除 outbox，接入 `pg-boss` 与 `remote_handle`。
- `0002_unified_multimodal_admin.sql`：为 `"user"` 增加 `role`（`user` / `admin`），新增 `model_connections` 与 `model_deployments` 表。
- `0003_api_keys.sql`：新增 Better Auth `apikey` 表。
- `0004_user_quotas.sql`：新增 `quota_defaults` 与 `user_quotas` 表，支持管理员配置全局默认与单用户配额覆盖（含无限配额）。
