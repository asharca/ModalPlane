export type DocsLanguage = "zh" | "en";

type BilingualText = { zh: string; en: string };

const t = (pair: BilingualText, lang: DocsLanguage) => pair[lang];

const errorSchemaRef = { $ref: "#/components/schemas/ErrorResponse" };
const taskSchemaRef = { $ref: "#/components/schemas/TaskSnapshot" };
const assetSchemaRef = { $ref: "#/components/schemas/AssetSnapshot" };
const apiKeySchemaRef = { $ref: "#/components/schemas/ApiKeySnapshot" };
const createdApiKeySchemaRef = { $ref: "#/components/schemas/CreatedApiKeySnapshot" };
const jsonContent = (schema: Record<string, unknown>) => ({
  "application/json": { schema },
});

const bothAuth = [{ BearerAuth: [] }, { SessionCookie: [] }];
const sessionOnlyAuth = [{ SessionCookie: [] }];

function idPathParam(lang: DocsLanguage, description: BilingualText) {
  return {
    name: "id",
    in: "path",
    required: true,
    description: t(description, lang),
    schema: { type: "string", format: "uuid" },
  };
}

function pageParams(lang: DocsLanguage) {
  return [
    {
      name: "limit",
      in: "query",
      description: t(
        { zh: "每页数量（1–100，默认 50）", en: "Page size (1-100, default 50)" },
        lang,
      ),
      schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    },
    {
      name: "offset",
      in: "query",
      description: t({ zh: "偏移量（默认 0）", en: "Pagination offset (default 0)" }, lang),
      schema: { type: "integer", minimum: 0, maximum: 100_000, default: 0 },
    },
  ];
}

export function buildOpenApiDocument(lang: DocsLanguage = "zh") {
  const isZh = lang === "zh";

  return {
    openapi: "3.1.0",
    info: {
      title: isZh ? "ModalPlane 统一多模态 API" : "ModalPlane Unified Multimodal API",
      version: "0.2.0",
      description: isZh
        ? "通过管理员配置的模型部署，统一完成文本生成、文档解析（MinerU）、图像理解与生成、语音转写与合成、视频抽帧理解与视频生成。\n\n" +
          "## 调用流程\n\n" +
          "1. 调用 `GET /api/v1/models`，按能力（`operation`）与限制（`inputs` / `parameterSchema`）选择已启用的 `deploymentId`。\n" +
          '2. 若所选模型需要文件输入（`type: "asset"`）：\n' +
          "   - 调用 `POST /api/v1/uploads` 声明文件名与字节大小，获取一次性 `uploadUrl`。\n" +
          "   - 向 `PUT /api/v1/uploads/{id}/content` 直接发送原始二进制流（`Content-Type: application/octet-stream`），服务端校验魔数并将状态置为 `ready`。\n" +
          "3. 调用 `POST /api/v1/tasks`（必须携带唯一 `Idempotency-Key` 请求头），提交 `operation`、`deploymentId`、`inputs` 与 `parameters`。\n" +
          "4. 轮询 `GET /api/v1/tasks/{id}` 直至终态（`succeeded` / `failed` / `canceled`），产出文件通过 `/api/v1/assets/{assetId}/download` 鉴权下载或流式播放。\n\n" +
          "## 认证方式\n\n" +
          "### 1. API 密钥（推荐用于程序、脚本与 SDK）\n" +
          "在网页控制台的「API 密钥」（`/keys`）页面创建以 `mp_` 开头的密钥，并在请求头中携带：\n\n" +
          "```\nAuthorization: Bearer mp_xxxxxxxxxxxxxxxx\n```\n\n" +
          "使用 API 密钥时无需浏览器 `Origin` 头；出于最小权限原则，API 密钥不可访问 `/api/v1/api-keys` 与管理员接口 `/api/v1/admin/*`。\n\n" +
          "### 2. 网页会话 Cookie\n" +
          "通过 `/api/auth/sign-in/email` 登录后携带 `better-auth.session_token` Cookie；写请求（`POST` / `PUT` / `DELETE`）须携带与站点一致的 `Origin`。\n\n" +
          "## MCP（Model Context Protocol）服务端\n\n" +
          "ModalPlane 同时在 `POST /mcp` 提供无状态 **Streamable HTTP MCP** 服务，供 Claude Code、Cursor、Antigravity 等 Agent 客户端直接调用。\n\n" +
          "- **认证方式**：仅接受 `Authorization: Bearer mp_...`（与多模态 API 共享密钥与用户配额/资产隔离边界）。\n" +
          "- **大文件带外传输**：先调用 `create_upload_slot` 获取 5 分钟一次性 `presignedUploadUrl`，通过 HTTP `PUT` 直接流式上传原始二进制；`read_asset` 同样会返回时效 5 分钟的 `presignedDownloadUrl`。\n" +
          "- **提供工具（12 个）**：`get_account_info`、`list_models`、`create_upload_slot`、`upload_asset`、`list_assets`、`read_asset`、`delete_asset`、`submit_task`、`list_tasks`、`get_task`、`cancel_task`、`delete_task`。\n" +
          "- **只读资源**：`modalplane://models`、`modalplane://account`。\n\n" +
          "## 实时流式语音（SSE & WebSocket）\n\n" +
          "- **SSE / 二进制流**：`POST /api/v1/stream/tts`（流式合成）与 `POST /api/v1/stream/asr`（分片 WAV 或原生 FunASR 流式转写）。\n" +
          "- **WebSocket 双向流**：`GET /api/v1/ws/tts`（`start` / `text` / `flush` / `cancel` / `end` + 二进制音频帧）与 `GET /api/v1/ws/asr`（`start` + PCM16 二进制帧 + `commit` / `end`，兼容服务端 VAD 智能断句与原生 `funasr.stream` 透传）。鉴权方式与 REST 一致，**禁止**将 API 密钥放在查询参数中。"
        : "Unified multimodal API for text generation, document parsing (MinerU), image understanding and generation, audio transcription/understanding/synthesis, video frame analysis, and video generation through administrator-configured deployments.\n\n" +
          "## Workflow\n\n" +
          "1. Call `GET /api/v1/models` and pick an enabled `deploymentId` matching your desired `operation`, input slots, and `parameterSchema`.\n" +
          '2. For file inputs (`type: "asset"`):\n' +
          "   - Call `POST /api/v1/uploads` with `filename` and exact `byteSize` to obtain an `uploadUrl`.\n" +
          "   - Stream raw file bytes (`Content-Type: application/octet-stream`) via `PUT /api/v1/uploads/{id}/content`; server-side magic-byte inspection marks the asset `ready`.\n" +
          "3. Call `POST /api/v1/tasks` with a unique `Idempotency-Key` header, passing `operation`, `deploymentId`, `inputs`, and `parameters`.\n" +
          "4. Poll `GET /api/v1/tasks/{id}` until terminal status (`succeeded`, `failed`, or `canceled`). Download or stream outputs via `/api/v1/assets/{assetId}/download`.\n\n" +
          "## Authentication\n\n" +
          "### 1. API Key (Programmatic Access)\n" +
          "Create an `mp_...` key on the **API Keys** (`/keys`) page in the web UI and pass it as a Bearer token:\n\n" +
          "```\nAuthorization: Bearer mp_xxxxxxxxxxxxxxxx\n```\n\n" +
          "Bearer API key requests do not require a browser `Origin` header. For least privilege, API keys cannot manage keys (`/api/v1/api-keys`) or call admin endpoints (`/api/v1/admin/*`).\n\n" +
          "### 2. Session Cookie (Web UI)\n" +
          "Sign in via `/api/auth/sign-in/email` to receive `better-auth.session_token`. Cookie-authenticated mutations (`POST`, `PUT`, `DELETE`) must carry a matching `Origin` header.\n\n" +
          "## MCP (Model Context Protocol)\n\n" +
          "ModalPlane also exposes a stateless **Streamable HTTP MCP** server at `POST /mcp` for agent clients such as Claude Code, Cursor, and Antigravity.\n\n" +
          "- **Authentication**: Accepts `Authorization: Bearer mp_...` (shares the exact key validation, quotas, and user isolation as `/api/v1/*`).\n" +
          "- **Out-of-Band File Transfer**: Call `create_upload_slot` to obtain a 5-minute single-use `presignedUploadUrl` and stream raw binary files directly via HTTP `PUT`; `read_asset` also includes a short-lived `presignedDownloadUrl`.\n" +
          "- **Tools (12)**: `get_account_info`, `list_models`, `create_upload_slot`, `upload_asset`, `list_assets`, `read_asset`, `delete_asset`, `submit_task`, `list_tasks`, `get_task`, `cancel_task`, `delete_task`.\n" +
          "- **Read-only Resources**: `modalplane://models`, `modalplane://account`.\n\n" +
          "## Real-Time Streaming Audio (SSE & WebSocket)\n\n" +
          "- **SSE / Binary Streams**: `POST /api/v1/stream/tts` (streaming synthesis) and `POST /api/v1/stream/asr` (chunked WAV or native FunASR streaming transcription).\n" +
          "- **Bidirectional WebSockets**: `GET /api/v1/ws/tts` (`start` / `text` / `flush` / `cancel` / `end` + binary audio frames) and `GET /api/v1/ws/asr` (`start` + PCM16 binary frames + `commit` / `end`, supporting server-side VAD chunking and native `funasr.stream` pass-through). Authentication matches REST; query-string API keys are rejected.",
    },
    servers: [{ url: "/" }],
    tags: [
      {
        name: "Multimodal",
        description: t(
          {
            zh: "模型目录、两段式私有资产上传下载与多模态异步任务。",
            en: "Model catalog, two-step private asset upload/download, and asynchronous multimodal tasks.",
          },
          lang,
        ),
      },
      {
        name: "API Keys",
        description: t(
          {
            zh: "API 密钥创建、查看与吊销（仅支持网页登录会话）。",
            en: "API key lifecycle management (Web session authentication only).",
          },
          lang,
        ),
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "API Key",
        },
        SessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "better-auth.session_token",
        },
      },
      schemas: {
        ErrorResponse: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code"],
              properties: {
                code: {
                  type: "string",
                  example: "INVALID_REQUEST",
                  description: t({ zh: "机器可读错误码", en: "Machine-readable error code" }, lang),
                },
              },
            },
          },
        },
        InputSlot: {
          oneOf: [
            {
              type: "object",
              required: ["name", "label", "type", "required", "maxChars"],
              properties: {
                name: { type: "string" },
                label: { type: "string" },
                type: { type: "string", enum: ["text"] },
                required: { type: "boolean" },
                maxChars: { type: "integer" },
              },
            },
            {
              type: "object",
              required: ["name", "label", "type", "required", "maxItems", "maxBytes", "mimeTypes"],
              properties: {
                name: { type: "string" },
                label: { type: "string" },
                type: { type: "string", enum: ["asset"] },
                required: { type: "boolean" },
                maxItems: { type: "integer" },
                maxBytes: { type: "integer" },
                mimeTypes: { type: "array", items: { type: "string" } },
              },
            },
          ],
        },
        PublicDeployment: {
          type: "object",
          required: [
            "id",
            "name",
            "operation",
            "model",
            "revision",
            "locality",
            "inputs",
            "outputs",
            "supportsCancel",
            "parameterSchema",
          ],
          properties: {
            id: { type: "string", example: "mineru-doc-parse" },
            name: { type: "string", example: "MinerU 3.4.4 文档解析" },
            operation: { type: "string", example: "document.parse" },
            model: { type: "string", example: "hybrid-engine" },
            revision: { type: "string", example: "3.4.4" },
            locality: { type: "string", enum: ["local", "external", "demo"] },
            inputs: { type: "array", items: { $ref: "#/components/schemas/InputSlot" } },
            outputs: {
              type: "array",
              items: {
                type: "string",
                enum: ["text", "json", "document", "image", "audio", "video"],
              },
            },
            supportsCancel: { type: "boolean" },
            streaming: {
              type: "array",
              items: { type: "string", enum: ["sse", "ws"] },
            },
            parameterSchema: { type: "object", additionalProperties: true },
          },
        },
        CurrentUserSnapshot: {
          type: "object",
          required: ["id", "name", "email", "role", "quotas"],
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            email: { type: "string", format: "email" },
            role: { type: "string", enum: ["user", "admin"] },
            quotas: {
              type: "object",
              required: [
                "activeTasks",
                "maxActiveTasks",
                "assetCount",
                "maxAssets",
                "storageBytes",
                "maxStorageBytes",
                "maxUploadBytes",
              ],
              properties: {
                activeTasks: { type: "integer" },
                maxActiveTasks: {
                  type: ["integer", "null"],
                  description: t(
                    {
                      zh: "活跃任务与并发流上限，null 表示无限",
                      en: "Active task and concurrent stream limit; null means unlimited",
                    },
                    lang,
                  ),
                },
                assetCount: { type: "integer" },
                maxAssets: {
                  type: ["integer", "null"],
                  description: t(
                    {
                      zh: "资产数量上限，null 表示无限",
                      en: "Asset count limit; null means unlimited",
                    },
                    lang,
                  ),
                },
                storageBytes: { type: "integer" },
                maxStorageBytes: {
                  type: ["integer", "null"],
                  description: t(
                    {
                      zh: "存储空间上限（字节），null 表示无限",
                      en: "Storage quota in bytes; null means unlimited",
                    },
                    lang,
                  ),
                },
                maxUploadBytes: {
                  type: ["integer", "null"],
                  description: t(
                    {
                      zh: "单文件上传与产物上限（字节），null 表示无限",
                      en: "Single-file upload and output limit in bytes; null means unlimited",
                    },
                    lang,
                  ),
                },
              },
            },
          },
        },
        AssetSnapshot: {
          type: "object",
          required: ["id", "filename", "mimeType", "byteSize", "status", "createdAt"],
          properties: {
            id: { type: "string", format: "uuid" },
            filename: { type: "string" },
            mimeType: { type: ["string", "null"] },
            byteSize: { type: "integer" },
            status: {
              type: "string",
              enum: ["pending", "uploading", "ready", "rejected"],
            },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        TaskInput: {
          oneOf: [
            {
              type: "object",
              required: ["slot", "type", "text"],
              properties: {
                slot: { type: "string" },
                type: { type: "string", enum: ["text"] },
                text: { type: "string", minLength: 1, maxLength: 32_000 },
              },
            },
            {
              type: "object",
              required: ["slot", "type", "assetId"],
              properties: {
                slot: { type: "string" },
                type: { type: "string", enum: ["asset"] },
                assetId: { type: "string", format: "uuid" },
              },
            },
          ],
        },
        CreateTaskRequest: {
          type: "object",
          required: ["operation", "deploymentId", "inputs"],
          properties: {
            operation: { type: "string", example: "text.generate" },
            deploymentId: { type: "string", example: "qwen4-chat" },
            inputs: {
              type: "array",
              minItems: 1,
              maxItems: 16,
              items: { $ref: "#/components/schemas/TaskInput" },
            },
            parameters: {
              type: "object",
              additionalProperties: true,
              default: {},
            },
          },
        },
        OutputReference: {
          type: "object",
          required: ["kind", "assetId", "filename", "mimeType"],
          properties: {
            kind: {
              type: "string",
              enum: ["text", "json", "document", "image", "audio", "video"],
            },
            assetId: { type: "string", format: "uuid" },
            filename: { type: "string" },
            mimeType: { type: "string" },
            preview: { type: "string" },
          },
        },
        NormalizedResult: {
          type: "object",
          required: ["outputs", "warnings"],
          properties: {
            outputs: {
              type: "array",
              items: { $ref: "#/components/schemas/OutputReference" },
            },
            warnings: { type: "array", items: { type: "string" } },
          },
        },
        TaskSnapshot: {
          type: "object",
          required: [
            "id",
            "title",
            "operation",
            "deploymentId",
            "deploymentName",
            "status",
            "phase",
            "errorCode",
            "result",
            "createdAt",
            "completedAt",
            "supportsCancel",
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            title: { type: "string" },
            operation: { type: "string" },
            deploymentId: { type: "string" },
            deploymentName: { type: "string" },
            status: {
              type: "string",
              enum: ["queued", "running", "cancel_requested", "succeeded", "failed", "canceled"],
            },
            phase: { type: "string" },
            errorCode: { type: ["string", "null"] },
            result: {
              oneOf: [{ $ref: "#/components/schemas/NormalizedResult" }, { type: "null" }],
            },
            createdAt: { type: "string", format: "date-time" },
            completedAt: { type: ["string", "null"], format: "date-time" },
            supportsCancel: { type: "boolean" },
            parameters: { type: "object", additionalProperties: true },
            inputs: { type: "array", items: { type: "object", additionalProperties: true } },
          },
        },
        TaskEvent: {
          type: "object",
          required: ["id", "taskId", "kind", "message", "createdAt"],
          properties: {
            id: { type: "string", format: "uuid" },
            taskId: { type: "string", format: "uuid" },
            kind: { type: "string" },
            message: { type: "string" },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        ApiKeySnapshot: {
          type: "object",
          required: [
            "id",
            "name",
            "start",
            "prefix",
            "enabled",
            "createdAt",
            "lastRequest",
            "expiresAt",
          ],
          properties: {
            id: { type: "string" },
            name: { type: ["string", "null"] },
            start: { type: ["string", "null"], example: "mp_AbCdE" },
            prefix: { type: ["string", "null"], example: "mp_" },
            enabled: { type: "boolean" },
            createdAt: { type: "string", format: "date-time" },
            lastRequest: { type: ["string", "null"], format: "date-time" },
            expiresAt: { type: ["string", "null"], format: "date-time" },
          },
        },
        CreatedApiKeySnapshot: {
          allOf: [
            { $ref: "#/components/schemas/ApiKeySnapshot" },
            {
              type: "object",
              required: ["key"],
              properties: {
                key: { type: "string", example: "mp_xxxxxxxxxxxxxxxxxxxxxxxx" },
              },
            },
          ],
        },
      },
    },
    paths: {
      "/api/v1/me": {
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "获取当前账户与配额", en: "Get current user and quotas" }, lang),
          description: t(
            {
              zh: "返回当前凭证所属用户的身份信息、角色以及实时活跃任务数、资产数量和存储配额。",
              en: "Returns the authenticated user's profile, role, and live active task/asset/storage quotas.",
            },
            lang,
          ),
          security: bothAuth,
          responses: {
            "200": {
              description: t({ zh: "账户信息与配额", en: "User profile and quotas" }, lang),
              content: jsonContent({ $ref: "#/components/schemas/CurrentUserSnapshot" }),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/models": {
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "列出可用模型部署", en: "List enabled model deployments" }, lang),
          description: t(
            {
              zh: "合并静态配置与数据库管理目录，返回已启用的公开部署列表（含支持能力、输入槽约束与 JSON 参数 Schema，绝不返回上游地址或密钥）。",
              en: "Merges static configuration and database-managed deployments, returning enabled public deployments with capability metadata, input constraints, and JSON parameter schemas.",
            },
            lang,
          ),
          security: bothAuth,
          responses: {
            "200": {
              description: t({ zh: "可用部署列表", en: "Available deployments" }, lang),
              content: jsonContent({
                type: "object",
                required: ["items"],
                properties: {
                  items: {
                    type: "array",
                    items: { $ref: "#/components/schemas/PublicDeployment" },
                  },
                },
              }),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/uploads": {
        post: {
          tags: ["Multimodal"],
          summary: t({ zh: "申请文件上传地址", en: "Request an asset upload slot" }, lang),
          description: t(
            {
              zh: "第一步：声明文件名与精确字节大小，服务端预校验配额与上传上限后返回 `pending` 资产与一次性 `uploadUrl`。",
              en: "Step 1: Declare filename and exact byteSize to allocate a pending asset and one-time uploadUrl after quota checks.",
            },
            lang,
          ),
          security: bothAuth,
          requestBody: {
            required: true,
            content: jsonContent({
              type: "object",
              required: ["filename", "byteSize"],
              properties: {
                filename: { type: "string", minLength: 1, maxLength: 180, example: "sample.pdf" },
                byteSize: { type: "integer", minimum: 1, example: 102400 },
              },
            }),
          },
          responses: {
            "201": {
              description: t({ zh: "上传槽位已创建", en: "Upload slot allocated" }, lang),
              content: jsonContent({
                type: "object",
                required: ["asset", "uploadUrl"],
                properties: {
                  asset: assetSchemaRef,
                  uploadUrl: {
                    type: "string",
                    example: "/api/v1/uploads/00000000-0000-0000-0000-000000000000/content",
                  },
                },
              }),
            },
            "400": {
              description: t({ zh: "文件名或大小无效", en: "Invalid filename or size" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "413": {
              description: t(
                { zh: "超过系统单文件大小上限", en: "Exceeds upload size limit" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
            "429": {
              description: t(
                { zh: "资产数量或存储配额已满", en: "Asset count or storage quota exceeded" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/uploads/{id}/content": {
        put: {
          tags: ["Multimodal"],
          summary: t({ zh: "上传文件二进制内容", en: "Upload raw binary asset content" }, lang),
          description: t(
            {
              zh: "第二步：直接将文件原始字节作为 `application/octet-stream` 请求体发送至第一步返回的 `uploadUrl`（不要用 multipart/form-data）。服务端完成字节长度校验、SHA-256 摘要计算及魔数格式检测后将资产置为 `ready`。",
              en: "Step 2: Stream raw file bytes directly with `Content-Type: application/octet-stream` (not multipart/form-data). The server verifies byteSize, computes SHA-256, checks file magic bytes, and transitions the asset to ready.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [idPathParam(lang, { zh: "待上传资产 UUID", en: "Pending asset UUID" })],
          requestBody: {
            required: true,
            content: {
              "application/octet-stream": {
                schema: { type: "string", format: "binary" },
              },
            },
          },
          responses: {
            "200": {
              description: t({ zh: "上传成功并已就绪", en: "Uploaded asset ready" }, lang),
              content: jsonContent(assetSchemaRef),
            },
            "400": {
              description: t(
                { zh: "格式不支持或大小不匹配", en: "Unsupported type or size mismatch" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "409": {
              description: t({ zh: "上传槽位不可用或已消费", en: "Upload slot unavailable" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "413": {
              description: t(
                { zh: "请求体超出上传上限", en: "Payload exceeds upload limit" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/assets": {
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "查询媒体资产列表", en: "List owned assets" }, lang),
          description: t(
            {
              zh: "分页查询当前用户的原始上传文件与任务产物，支持按模态分类（`image` / `audio` / `video` / `document` / `text` / `other`）与文件名关键字过滤。",
              en: "Paginate user-owned uploaded files and generated task outputs with optional modality kind and filename filters.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [
            ...pageParams(lang),
            {
              name: "kind",
              in: "query",
              description: t({ zh: "按媒体分类过滤", en: "Filter by asset modality kind" }, lang),
              schema: {
                type: "string",
                enum: ["image", "audio", "video", "document", "text", "other"],
              },
            },
            {
              name: "q",
              in: "query",
              description: t({ zh: "文件名搜索关键字", en: "Filename search query" }, lang),
              schema: { type: "string", maxLength: 120 },
            },
          ],
          responses: {
            "200": {
              description: t({ zh: "资产分页列表", en: "Paginated asset list" }, lang),
              content: jsonContent({
                type: "object",
                required: ["items", "total", "limit", "offset"],
                properties: {
                  items: { type: "array", items: assetSchemaRef },
                  total: { type: "integer" },
                  limit: { type: "integer" },
                  offset: { type: "integer" },
                },
              }),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/assets/{id}/download": {
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "下载或流式读取资产", en: "Download or stream an asset" }, lang),
          description: t(
            {
              zh: "按真实检测 MIME 返回文件内容，支持单个字节 `Range` 请求（返回 `206` 或 `416`）。传入 `download=1` 时强制以附件下载。",
              en: "Serves verified file bytes with single-range HTTP `Range` support (`206` / `416`). Pass `download=1` to force `Content-Disposition: attachment`.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [
            idPathParam(lang, { zh: "资产 UUID", en: "Asset UUID" }),
            {
              name: "download",
              in: "query",
              description: t(
                { zh: "传入 `1` 强制作为附件下载", en: "Set `1` to force attachment download" },
                lang,
              ),
              schema: { type: "string", enum: ["1"] },
            },
            {
              name: "Range",
              in: "header",
              description: t(
                {
                  zh: "可选单段字节范围，如 `bytes=0-1023`",
                  en: "Optional single byte range, e.g. `bytes=0-1023`",
                },
                lang,
              ),
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: t({ zh: "完整文件内容", en: "Full asset bytes" }, lang),
              content: {
                "application/octet-stream": { schema: { type: "string", format: "binary" } },
              },
            },
            "206": {
              description: t({ zh: "部分字节范围内容", en: "Partial byte range bytes" }, lang),
              content: {
                "application/octet-stream": { schema: { type: "string", format: "binary" } },
              },
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "资产不存在或无权访问", en: "Asset not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "416": {
              description: t(
                { zh: "请求字节范围无效（空响应体）", en: "Invalid byte range (empty body)" },
                lang,
              ),
            },
          },
        },
      },
      "/api/v1/assets/{id}": {
        delete: {
          tags: ["Multimodal"],
          summary: t({ zh: "删除未被引用的资产", en: "Delete an unreferenced asset" }, lang),
          description: t(
            {
              zh: "删除当前用户不再被任何任务引用的资产并释放磁盘空间；正在上传或仍被任务引用的资产返回 `409`。",
              en: "Deletes an owned asset that is not uploading and not referenced by any task.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [idPathParam(lang, { zh: "资产 UUID", en: "Asset UUID" })],
          responses: {
            "204": { description: t({ zh: "已删除", en: "Deleted" }, lang) },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "资产不存在", en: "Asset not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "409": {
              description: t(
                { zh: "资产正被任务引用或上传中", en: "Asset in use or uploading" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/tasks": {
        post: {
          tags: ["Multimodal"],
          summary: t({ zh: "提交统一多模态任务", en: "Create a multimodal task" }, lang),
          description: t(
            {
              zh:
                "按所选 `deploymentId` 的输入槽与参数 schema 原子创建任务并投递至队列。\n\n" +
                "- 必须携带 16–100 位字母/数字/`_`/`-` 组成的 `Idempotency-Key` 请求头。\n" +
                "- 同一用户同一 `Idempotency-Key` 提交完全一致的请求返回 `200` 及既有任务（`reused: true`）；参数不同返回 `409 IDEMPOTENCY_CONFLICT`。\n" +
                "- 新创建任务返回 `202`，随后请轮询 `GET /api/v1/tasks/{id}`。",
              en:
                "Atomically creates a task row and enqueues a worker job for the selected `deploymentId`.\n\n" +
                "- Requires an `Idempotency-Key` header matching `^[A-Za-z0-9_-]{16,100}$`.\n" +
                "- Repeating an identical payload with the same key returns `200` with `reused: true`; a different payload with the same key returns `409 IDEMPOTENCY_CONFLICT`.\n" +
                "- Newly queued tasks return `202`; poll `GET /api/v1/tasks/{id}` for completion.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: true,
              description: t(
                {
                  zh: "客户端生成的幂等键（16–100 位，支持 A-Za-z0-9_-）",
                  en: "Client-generated idempotency key (16-100 chars: A-Za-z0-9_-)",
                },
                lang,
              ),
              schema: { type: "string", pattern: "^[A-Za-z0-9_-]{16,100}$" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateTaskRequest" },
                examples: {
                  textGenerate: {
                    summary: t({ zh: "文本对话 (text.generate)", en: "Text generation" }, lang),
                    value: {
                      operation: "text.generate",
                      deploymentId: "qwen4-chat",
                      inputs: [
                        { slot: "text", type: "text", text: "用三句话总结多模态平台的优势。" },
                      ],
                      parameters: { temperature: 0.7, maxTokens: 512 },
                    },
                  },
                  documentParse: {
                    summary: t(
                      { zh: "文档解析 (document.parse / MinerU)", en: "Document parsing (MinerU)" },
                      lang,
                    ),
                    value: {
                      operation: "document.parse",
                      deploymentId: "mineru-doc-parse",
                      inputs: [
                        {
                          slot: "document",
                          type: "asset",
                          assetId: "00000000-0000-4000-8000-000000000001",
                        },
                      ],
                      parameters: { backend: "hybrid-engine", effort: "medium", language: "ch" },
                    },
                  },
                  visionDescribe: {
                    summary: t(
                      { zh: "图片理解 (image.describe)", en: "Image understanding" },
                      lang,
                    ),
                    value: {
                      operation: "image.describe",
                      deploymentId: "qwen4-vision",
                      inputs: [
                        {
                          slot: "image",
                          type: "asset",
                          assetId: "00000000-0000-4000-8000-000000000002",
                        },
                        { slot: "prompt", type: "text", text: "识别图中表格并提取关键结论。" },
                      ],
                      parameters: { detail: "high" },
                    },
                  },
                  transcription: {
                    summary: t(
                      { zh: "语音转写 (audio.transcribe)", en: "Audio transcription" },
                      lang,
                    ),
                    value: {
                      operation: "audio.transcribe",
                      deploymentId: "funasr-transcribe",
                      inputs: [
                        {
                          slot: "audio",
                          type: "asset",
                          assetId: "00000000-0000-4000-8000-000000000003",
                        },
                      ],
                      parameters: {},
                    },
                  },
                  speech: {
                    summary: t({ zh: "语音合成 (audio.synthesize)", en: "Text to speech" }, lang),
                    value: {
                      operation: "audio.synthesize",
                      deploymentId: "cosyvoice-tts",
                      inputs: [
                        {
                          slot: "text",
                          type: "text",
                          text: "你好，欢迎使用 ModalPlane 统一多模态平台。",
                        },
                      ],
                      parameters: { voice: "warm-companion" },
                    },
                  },
                  videoDescribe: {
                    summary: t(
                      { zh: "视频抽帧理解 (video.describe)", en: "Video frame description" },
                      lang,
                    ),
                    value: {
                      operation: "video.describe",
                      deploymentId: "qwen4-video",
                      inputs: [
                        {
                          slot: "video",
                          type: "asset",
                          assetId: "00000000-0000-4000-8000-000000000004",
                        },
                        { slot: "prompt", type: "text", text: "总结视频画面中的操作步骤。" },
                      ],
                      parameters: { maxFrames: 8 },
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: t(
                { zh: "命中已有幂等任务", en: "Existing task returned via idempotency key" },
                lang,
              ),
              content: jsonContent({
                type: "object",
                required: ["task", "reused"],
                properties: { task: taskSchemaRef, reused: { type: "boolean", enum: [true] } },
              }),
            },
            "202": {
              description: t({ zh: "任务已接受并入队", en: "Task accepted and queued" }, lang),
              content: jsonContent({
                type: "object",
                required: ["task", "reused"],
                properties: { task: taskSchemaRef, reused: { type: "boolean", enum: [false] } },
              }),
            },
            "400": {
              description: t(
                { zh: "输入槽、参数或模型不合法", en: "Invalid request, slot, or parameters" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "409": {
              description: t(
                { zh: "幂等键冲突或模型未启用", en: "Idempotency conflict or model disabled" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
            "429": {
              description: t({ zh: "进行中任务数达到上限", en: "Active task quota reached" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "分页查询任务列表", en: "List owned tasks" }, lang),
          description: t(
            {
              zh: "按创建时间倒序分页返回当前用户的多模态任务，支持按状态、能力（`operation`）与标题关键字筛选。",
              en: "Lists user-owned tasks in reverse chronological order with optional status, operation, and title filters.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [
            ...pageParams(lang),
            {
              name: "status",
              in: "query",
              description: t({ zh: "按任务状态过滤", en: "Filter by task status" }, lang),
              schema: {
                type: "string",
                enum: ["queued", "running", "cancel_requested", "succeeded", "failed", "canceled"],
              },
            },
            {
              name: "operation",
              in: "query",
              description: t(
                { zh: "按能力标识过滤，如 `document.parse`", en: "Filter by operation name" },
                lang,
              ),
              schema: { type: "string", maxLength: 80 },
            },
            {
              name: "q",
              in: "query",
              description: t({ zh: "任务标题关键字", en: "Task title search query" }, lang),
              schema: { type: "string", maxLength: 120 },
            },
          ],
          responses: {
            "200": {
              description: t({ zh: "任务分页列表", en: "Paginated tasks" }, lang),
              content: jsonContent({
                type: "object",
                required: ["items", "total", "limit", "offset"],
                properties: {
                  items: { type: "array", items: taskSchemaRef },
                  total: { type: "integer" },
                  limit: { type: "integer" },
                  offset: { type: "integer" },
                },
              }),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/tasks/{id}": {
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "查询任务详情与产物", en: "Get task detail and outputs" }, lang),
          description: t(
            {
              zh: "获取单个任务的实时状态、执行阶段（`phase`）、解析后的输入详情（`inputs`）、参数以及 `result.outputs` 产出引用。",
              en: "Returns full task status, current phase, resolved inputs, parameters, and normalized `result.outputs` references.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [idPathParam(lang, { zh: "任务 UUID", en: "Task UUID" })],
          responses: {
            "200": {
              description: t({ zh: "任务详情", en: "Task detail" }, lang),
              content: jsonContent(taskSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "任务不存在", en: "Task not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
        delete: {
          tags: ["Multimodal"],
          summary: t({ zh: "删除终态任务记录", en: "Delete a terminal task" }, lang),
          description: t(
            {
              zh: "删除已处于终态（`succeeded` / `failed` / `canceled`）的任务记录，保留其产出资产；仍在排队或执行中的任务返回 `409 TASK_ACTIVE`。",
              en: "Deletes a terminal task record while keeping generated assets in the library. Active tasks return `409 TASK_ACTIVE`.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [idPathParam(lang, { zh: "任务 UUID", en: "Task UUID" })],
          responses: {
            "204": { description: t({ zh: "已删除", en: "Deleted" }, lang) },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "任务不存在", en: "Task not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "409": {
              description: t(
                { zh: "任务仍在运行不可删除", en: "Active task cannot be deleted" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/tasks/{id}/cancel": {
        post: {
          tags: ["Multimodal"],
          summary: t({ zh: "取消任务", en: "Cancel a task" }, lang),
          description: t(
            {
              zh: "排队中任务立即取消；运行中任务仅当所用适配器声明 `supportsCancel: true` 时请求合作式停止，否则返回 `409 CANCEL_NOT_SUPPORTED`。",
              en: "Immediately cancels queued tasks. Running tasks may be canceled only if the deployment declares `supportsCancel: true`.",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [idPathParam(lang, { zh: "任务 UUID", en: "Task UUID" })],
          responses: {
            "200": {
              description: t({ zh: "更新后的任务状态", en: "Updated task status" }, lang),
              content: jsonContent(taskSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "任务不存在", en: "Task not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "409": {
              description: t(
                { zh: "当前状态或模型不支持取消", en: "Cancellation not supported" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/tasks/{id}/events": {
        get: {
          tags: ["Multimodal"],
          summary: t({ zh: "查询任务事件时间线", en: "Get task event timeline" }, lang),
          description: t(
            {
              zh: "按时间顺序返回任务的执行状态事件（最多 200 条）。",
              en: "Returns chronological execution events for the task (up to 200 entries).",
            },
            lang,
          ),
          security: bothAuth,
          parameters: [idPathParam(lang, { zh: "任务 UUID", en: "Task UUID" })],
          responses: {
            "200": {
              description: t({ zh: "事件列表", en: "Task events" }, lang),
              content: jsonContent({
                type: "object",
                required: ["items"],
                properties: {
                  items: { type: "array", items: { $ref: "#/components/schemas/TaskEvent" } },
                },
              }),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "任务不存在", en: "Task not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/stream/tts": {
        post: {
          tags: ["Streaming"],
          summary: t({ zh: "流式语音合成（SSE / 二进制）", en: "Streaming text-to-speech" }, lang),
          description: t(
            {
              zh: '对声明支持 `sse` 的 `audio.synthesize` 部署实时流式输出合成音频。默认返回 `text/event-stream`（`meta`/`segment`/`audio`/`done`/`error`），传入 `format: "binary"` 时直接返回原始音频流。',
              en: 'Streams synthesized audio from an `audio.synthesize` deployment declaring `sse` support. Returns `text/event-stream` (`meta`/`segment`/`audio`/`done`/`error`) by default, or raw binary audio when `format: "binary"` is set.',
            },
            lang,
          ),
          security: bothAuth,
          requestBody: {
            required: true,
            content: jsonContent({
              type: "object",
              required: ["deploymentId", "text"],
              properties: {
                deploymentId: { type: "string", example: "cosyvoice-tts" },
                text: { type: "string", minLength: 1, maxLength: 32000 },
                parameters: { type: "object", additionalProperties: true },
                format: { type: "string", enum: ["sse", "binary"] },
                instruction: {
                  type: "string",
                  maxLength: 2000,
                  description: t(
                    {
                      zh: "可选：音色设计或风格语气指令（支持 Breeze-TTS 2 与 CosyVoice 3 Instruct）。",
                      en: "Optional voice design or delivery instruction (Breeze-TTS 2 / CosyVoice 3 Instruct).",
                    },
                    lang,
                  ),
                },
                promptText: {
                  type: "string",
                  maxLength: 2000,
                  description: t(
                    {
                      zh: "可选：CosyVoice 3 零样本参考音频文字稿。",
                      en: "Optional transcript for CosyVoice 3 zero-shot reference audio.",
                    },
                    lang,
                  ),
                },
                refText: {
                  type: "string",
                  maxLength: 2000,
                  description: t(
                    {
                      zh: "可选：Breeze-TTS 2 参考音频文字稿（需与 referenceAssetId 成对提供）。",
                      en: "Optional transcript for Breeze-TTS 2 reference audio (paired with referenceAssetId).",
                    },
                    lang,
                  ),
                },
                referenceAssetId: {
                  type: "string",
                  format: "uuid",
                  description: t(
                    {
                      zh: "可选：当前用户已就绪的参考音频资产 ID（音色克隆 / 风格指令）。",
                      en: "Optional ready reference audio asset UUID owned by the caller.",
                    },
                    lang,
                  ),
                },
              },
            }),
          },
          responses: {
            "200": {
              description: t(
                {
                  zh: "SSE 事件流或原始二进制音频流",
                  en: "SSE event stream or binary audio stream",
                },
                lang,
              ),
              content: {
                "text/event-stream": { schema: { type: "string" } },
                "audio/pcm": { schema: { type: "string", format: "binary" } },
                "audio/mpeg": { schema: { type: "string", format: "binary" } },
                "audio/wav": { schema: { type: "string", format: "binary" } },
              },
            },
            "400": {
              description: t(
                { zh: "请求无效或模型不支持流式", en: "Invalid request or streaming unsupported" },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "429": {
              description: t({ zh: "超出并发流上限", en: "Concurrency limit reached" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/stream/asr": {
        post: {
          tags: ["Streaming"],
          summary: t({ zh: "流式语音转写（SSE）", en: "Streaming speech transcription" }, lang),
          description: t(
            {
              zh: "通过 `multipart/form-data` 上传音频并对支持 `sse` 的 `audio.transcribe` 部署返回渐进式 SSE 转写事件（`meta`/`segment`/`done`/`error`）。长 WAV 文件会自动切片顺序转写；`funasr.stream` 会透传原生 2pass 实时结果。",
              en: "Uploads audio via `multipart/form-data` and streams progressive transcription SSE events (`meta`/`segment`/`done`/`error`) from an `audio.transcribe` deployment declaring `sse` support. Long mono PCM16 WAV files are sliced sequentially; `funasr.stream` relays native 2pass updates.",
            },
            lang,
          ),
          security: bothAuth,
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["deploymentId", "file"],
                  properties: {
                    deploymentId: { type: "string", example: "funasr-transcribe" },
                    file: { type: "string", format: "binary" },
                    parameters: { type: "string" },
                    chunkSeconds: { type: "integer", minimum: 5, maximum: 60, default: 20 },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: t({ zh: "SSE 转写事件流", en: "SSE transcription event stream" }, lang),
              content: {
                "text/event-stream": { schema: { type: "string" } },
              },
            },
            "400": {
              description: t(
                {
                  zh: "请求无效、格式不支持或不支持流式",
                  en: "Invalid request or unsupported format",
                },
                lang,
              ),
              content: jsonContent(errorSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录或凭证无效", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "429": {
              description: t({ zh: "超出并发流上限", en: "Concurrency limit reached" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/api-keys": {
        get: {
          tags: ["API Keys"],
          summary: t({ zh: "列出我的 API 密钥", en: "List API keys" }, lang),
          description: t(
            {
              zh: "列出当前用户创建的 API 密钥摘要（含前缀、启用状态与最近使用时间，不含明文与哈希）。仅限网页登录会话调用。",
              en: "Lists API key summaries owned by the authenticated session user (never returns key hashes or plaintext). Session cookie required.",
            },
            lang,
          ),
          security: sessionOnlyAuth,
          responses: {
            "200": {
              description: t({ zh: "API 密钥列表", en: "List of API keys" }, lang),
              content: jsonContent({
                type: "object",
                required: ["items"],
                properties: {
                  items: { type: "array", items: apiKeySchemaRef },
                },
              }),
            },
            "401": {
              description: t({ zh: "未登录", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "403": {
              description: t({ zh: "禁止使用 API 密钥管理密钥", en: "Web session required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
        post: {
          tags: ["API Keys"],
          summary: t({ zh: "创建 API 密钥", en: "Create an API key" }, lang),
          description: t(
            {
              zh: "为当前用户签发一枚以 `mp_` 开头的新 API 密钥；完整密钥仅在创建响应中返回一次。仅限网页登录会话调用，单用户最多保留 50 枚密钥。",
              en: "Issues a new `mp_` API key for the current user. The full plaintext key is returned once upon creation. Session cookie required (max 50 keys per user).",
            },
            lang,
          ),
          security: sessionOnlyAuth,
          requestBody: {
            required: false,
            content: jsonContent({
              type: "object",
              properties: {
                name: { type: "string", minLength: 1, maxLength: 64, example: "CLI / 自动化脚本" },
              },
            }),
          },
          responses: {
            "201": {
              description: t(
                { zh: "API 密钥已创建（含一次性明文 key）", en: "API key created" },
                lang,
              ),
              content: jsonContent(createdApiKeySchemaRef),
            },
            "400": {
              description: t({ zh: "名称格式不合法", en: "Invalid request" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "401": {
              description: t({ zh: "未登录", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "403": {
              description: t({ zh: "禁止使用 API 密钥管理密钥", en: "Web session required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "409": {
              description: t({ zh: "已达到 API 密钥数量上限", en: "API key limit reached" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
      "/api/v1/api-keys/{id}": {
        delete: {
          tags: ["API Keys"],
          summary: t({ zh: "删除 / 吊销 API 密钥", en: "Revoke an API key" }, lang),
          description: t(
            {
              zh: "永久吊销并删除指定的 API 密钥，吊销后该令牌立即失效。仅限网页登录会话调用。",
              en: "Deletes and revokes an owned API key immediately. Session cookie required.",
            },
            lang,
          ),
          security: sessionOnlyAuth,
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: t({ zh: "API 密钥 ID", en: "API key ID" }, lang),
              schema: { type: "string" },
            },
          ],
          responses: {
            "204": { description: t({ zh: "已吊销并删除", en: "Revoked and deleted" }, lang) },
            "401": {
              description: t({ zh: "未登录", en: "Authentication required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "403": {
              description: t({ zh: "禁止使用 API 密钥管理密钥", en: "Web session required" }, lang),
              content: jsonContent(errorSchemaRef),
            },
            "404": {
              description: t({ zh: "密钥不存在", en: "API key not found" }, lang),
              content: jsonContent(errorSchemaRef),
            },
          },
        },
      },
    },
  };
}

export function renderScalarDocsHtml(lang: DocsLanguage = "zh"): string {
  const configurations = (["zh", "en"] as const).map((language) => ({
    title: language === "zh" ? "简体中文" : "English",
    slug: language,
    url: `/api/openapi?lang=${language}`,
    default: language === lang,
    theme: "default",
    localization: { locale: language === "zh" ? "zh-CN" : "en" },
  }));

  return `<!doctype html>
<html lang="${lang === "zh" ? "zh-CN" : "en"}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="icon" href="/favicon.ico" sizes="any" />
    <title>ModalPlane API 文档</title>
  </head>
  <body>
    <div id="app"></div>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.62.0"></script>
    <script>Scalar.createApiReference('#app', ${JSON.stringify(configurations)})</script>
  </body>
</html>`;
}
