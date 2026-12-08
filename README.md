# ModalPlane

**多模态内容理解与生成工作台。** 输入文字或文件，选择平台已启用的模型，执行任务并保存可复用产物。

> 当前为 `0.1.0-alpha.1` 开发基础版，不是完整上线版本。
> 已有实现与未验证部分见 [验证记录](docs/verification.md)。

## 已写入的实现

- React 工作台：认证页、能力选择、输入表单、模型目录、任务列表/详情、资产列表。
- 使用你的 **`@asharca/ui@0.2.3`** 控件与 `WorkspaceSidebar`，没有复制组件库。
- Hono API + Better Auth 会话认证，文件与任务按账户授权。
- PostgreSQL + Drizzle；任务行与 pg-boss 作业在同一事务写入，不需要 outbox 或 Redis。
- 能力即数据：适配器发布输入槽、产物类型与参数 schema，部署配置只能收窄限制；目录、API、Worker 与界面不按模型品牌分支。
- 独立 Worker：执行尝试、令牌隔离旧执行结果、产物流式写入存储；远端异步任务的 handle 持久化后，Worker 重启会继续查询而不是失败。
- 私有本地存储：有界流式上传、实际字节计数、服务端 SHA-256、文件签名探测、鉴权下载。
- 请求幂等键、输入兼容校验、基本文件/活跃任务配额、任务取消。
- Echo 链路测试适配器；OpenAI 兼容音频转写和 TTS 的适配器代码（真实服务尚未联调）。

**尚未实现**：MinerU/Unlimited-OCR 迁移、旧 OCR API 兼容、API Key 管理、S3 与分片续传、视频推理、图像/视频生成、在线模型管理、GPU 调度、完整计量计费。未接入的能力在界面显示“未接入”，不可提交。

## 技术栈

| 职责 | 复用的库 |
|---|---|
| 前端 | React 19、Vite、Tailwind CSS 4、@asharca/ui |
| 请求/状态 | TanStack Query、React Router、React Hook Form、react-dropzone |
| API / 校验 | Hono、Zod |
| 认证 | Better Auth + 官方 Drizzle adapter |
| 数据 | PostgreSQL、Drizzle ORM |
| 异步执行 | pg-boss（PostgreSQL 队列） |
| 兼容音频协议 | 官方 OpenAI JS SDK，仅作为可配置协议客户端 |
| 工程 | pnpm Workspaces、TypeScript、Vitest、Biome |

API 和 Worker 首版统一以 Node 24 运行，减少跨运行时验证面；Hono 与核心协议没有绑定 Bun 特有接口。这是对原方案的一个明确收敛，而不是重写业务逻辑为另一门语言。

## 1. 本机开发

前提：Node 24、pnpm 10.32.1、Docker Compose。首次安装需要可访问 npm registry。

```bash
corepack enable
corepack prepare pnpm@10.32.1 --activate
node scripts/install.mjs
pnpm setup:local

docker compose up -d postgres
pnpm db:migrate   # SQL 迁移 + pg-boss schema 与队列
pnpm user:create
pnpm dev
```

打开 `http://localhost:5173`，用 `user:create` 输出的账户密码登录。API 在 `http://localhost:3001`。API 和 Worker 都从仓库根目录启动并共享 `.data/assets`。

默认只启用显式标注为非 AI 的 **Pipeline Echo**：它验证登录、任务提交、队列、Worker、资产保存与下载，不会假装调用任何模型。

`pnpm setup:local` 只在 `.env` 不存在时生成随机凭据，不覆盖已有配置。注册默认关闭；管理员使用 `pnpm user:create` 创建本地账户。开发环境可以显式设置 `ALLOW_SIGN_UP=true`。

**依赖锁说明：** 交付时 npm DNS 不可达，无法生成真实 `pnpm-lock.yaml`。首次 `node scripts/install.mjs` 会解析依赖并生成锁文件；请审查并提交。锁文件存在后脚本始终使用 frozen 安装。不要用宽松 peer 检查掩盖 `@asharca/ui` 与 assistant-ui 的版本冲突。

## 2. Docker 单机开发栈

```bash
# node scripts/install.mjs 并非生成环境文件的前提；setup 脚本仅依赖 Node 内置模块。
node scripts/init-env.mjs
docker compose up -d --build
# 在容器中建立账户：
docker compose exec api pnpm user:create
```

打开 `http://localhost:3001`。Compose 在容器中使用内部 PostgreSQL 地址（队列也在其中），API 与 Worker 共享资产卷。

Docker 构建会执行 typecheck 和 Web build；未通过时不会把失败构建当作可运行镜像。提供的 Compose 只绑定本机回环端口，**不是互联网生产配置**。

容器内 `127.0.0.1` 不是宿主机模型服务。使用实际可路由的服务地址，例如同一 Compose 网络的服务名；不要照搬模型示例地址。

## 3. 模型部署配置

修改 `config/models.local.json`（该文件不进入 Git，外层是数组，参照 `config/models.example.json`）：

```json
{
  "id": "local-asr",
  "name": "本地语音转写",
  "adapter": "openai-compatible.transcription",
  "model": "实际服务暴露的模型名",
  "revision": "固定模型或镜像版本",
  "locality": "local",
  "enabled": true,
  "baseUrl": "http://实际服务地址:8000/v1",
  "apiKeyEnv": "COMPATIBLE_API_KEY",
  "inputs": { "audio": { "maxBytes": 10485760, "mimeTypes": ["audio/wav", "audio/mpeg"] } }
}
```

- `adapter` 选择实现；`operation` 可省略，默认取适配器声明的能力。
- `inputs` 可选，按输入槽名**只能收窄**适配器限制：`maxBytes`、`maxItems`、`mimeTypes`（资产槽）或 `maxChars`（文字槽）。未知槽、放宽限制、列表外的 MIME 或类型不符的限制项会让 API/Worker 启动失败。
- 需要连接的适配器必须同时给出 `baseUrl` 和 `apiKeyEnv`；不需要连接的适配器不能给出它们。
- `demo.echo` 不能写在配置文件中，只能通过 `ENABLE_DEMO_ADAPTER=true` 以 `demo-echo` 出现。
- 凭据只放 `.env`（如 `COMPATIBLE_API_KEY`）。API 与 Worker 必须使用同一份配置与凭据环境；保存后重启它们。

内置适配器：

| adapter | 能力 | 输入槽 | 产物 | 参数 |
|---|---|---|---|---|
| `openai-compatible.transcription` | audio.transcribe | `audio`：音频文件 1 个，≤25 MiB | text | `language?` |
| `openai-compatible.speech` | audio.synthesize | `text`：≤4000 字 | audio（WAV） | `voice`、`speed` |
| `demo.echo`（仅环境变量启用） | system.echo | `text`：≤20000 字 | text | `delayMs` |

- 转写要求服务实现 `/audio/transcriptions`，接受 multipart 音频并返回 `{ "text": "..." }`。
- 语音要求服务实现 `/audio/speech`，支持配置中的音色和语速，按请求返回 WAV。不是所有“兼容”服务都支持这些参数。
- 当前适配器不会虚构转写时间戳、说话人分离或执行中取消能力。
- 外部服务连接必须使用 HTTPS；凭据和服务地址不会出现在公开模型 DTO 中。
- SDK 自动重试关闭，这两个部署不可自动重放。出现不确定执行错误时由管理员核查，避免重复费用。

从旧版本升级：旧格式（`compatible.asr` / `compatible.tts`、`maxInputBytes`、`maxTextChars`）会被拒绝，请按上面的格式改写。`pnpm db:migrate` 会删除 outbox 表，并把仍在执行中的旧任务标记为 `TASK_PROTOCOL_RETIRED`；Redis 已不再使用。

## 4. 单点登录（OIDC）

同时设置 `OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET` 后，登录页出现 SSO 按钮（名称取 `OIDC_PROVIDER_NAME`）。在身份提供方登记机密客户端，回调地址为 `<BETTER_AUTH_URL>/api/auth/callback/sso`，scope 为 `openid profile email`。

身份提供方通常允许任何人注册，所以登录成功不等于有权限：`ALLOW_SIGN_UP=false` 时 SSO 不会自动创建账户。管理员先用 `pnpm user:create` 以同一邮箱创建账户；用户第一次 SSO 登录且 SSO 侧邮箱已验证时，账户与 SSO 的 `sub` 绑定。退出只清除 ModalPlane 会话，不登出 SSO。

## 5. 用 Coolify 部署

使用 Docker Compose 构建方式，Compose 文件选 `compose.coolify.yaml`，把域名绑定到 `api` 服务的 3001 端口。必须设置 `PUBLIC_ORIGIN`（如 `https://mp.example.com`）、`POSTGRES_PASSWORD`、`BETTER_AUTH_SECRET`（≥32 个随机字符），可选 `OIDC_*`。模型配置在应用的 Storages 中编辑 `config/models.local.json`，改后重启 api 与 worker。首个账户在 api 容器中运行 `pnpm user:create`。

## 6. 验证

```bash
pnpm test:core        # 无业务依赖的真实核心/文件 I/O 测试
pnpm typecheck       # 需要完成依赖安装
pnpm test            # Zod/配置边界测试
pnpm build

# 单独准备名为 modalplane_test 的测试数据库，不要指向业务库。
INTEGRATION_DATABASE_URL=postgresql://.../modalplane_test \
pnpm test:integration
```

CI 配置包含独立 PostgreSQL 服务、认证与权限测试、任务与 pg-boss 作业的原子写入、Echo Worker、远端任务等待/恢复和下载链路测试。**这些配置的存在不代表它们已经在本交付环境运行。**

## 目录

```text
apps/api       Hono + Better Auth
apps/worker    pg-boss Worker（执行、恢复、死信处理）
apps/web       React + @asharca/ui
packages/core       类型、Zod 协议、领域校验
packages/database   Drizzle schema 与人工审查的 SQL migration
packages/storage    私有本地流式存储
packages/runtime    环境、部署目录（描述 + 收窄配置）与 pg-boss 队列
packages/adapters   适配器描述（descriptors）与 Echo / 兼容 ASR / TTS 实现
```

## 文档

[架构](docs/architecture.md) · [里程碑](docs/roadmap.md) · [API](docs/api.md) · [验证记录](docs/verification.md) · [从 OcrPlane 迁移](docs/migration-from-ocrplane.md) · [上游来源](docs/upstream.md)

## 授权

尚未替项目所有者选择开源许可证。`package.json` 中各工作区为 private，GitHub 仓库为私有。依赖保留各自许可证；`@asharca/ui` 为独立引用，没有把它的 MIT 许可证套用到整个新项目。
