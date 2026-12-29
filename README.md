# ModalPlane

**统一多模态内容理解与生成工作台。** 接受文字、文档、图片、音频、视频输入，在隔离队列中调度已配置模型，输出文字、结构化文档、图片、音频与视频并保存为可复用私有资产。

<p align="center">
  <a href="docs/assets/promo.mp4">
    <img src="docs/assets/promo-preview.webp" alt="ModalPlane 统一多模态工作台宣传预览" width="100%" />
  </a>
</p>
<p align="center">
  <sub>点击预览图查看或下载 <a href="docs/assets/promo.mp4">1080p 含配乐完整宣传视频（MP4）</a></sub>
</p>

> 当前为 `0.2.0-alpha.1` 统一多模态版本。
> 实测与未覆盖边界见 [验证记录](docs/verification.md)。

## 已实现能力

- **beUI 统一工作台**（基于 `https://asharca.github.io/ui/llms.txt`）：
  - `WorkspaceSidebarShell` + `WorkspaceSidebar` 侧栏工作区与 `⌘K` 快捷命令面板；
  - 明暗主题视图切换（`ThemeToggle`）、全局 `AnimatedToastStack`、图片灯箱（`ImageViewer`）、进度动效（`AIThinkingLoader` / `ImageGeneration`）；
  - 统一多模态工作台、任务中心（搜索/过滤/取消/删除）、富媒体任务详情（Markdown 渲染、JSON、图片画廊、Range 音视频播放、产物一键复用送回工作台）、网格/列表资产库、模型目录、管理员连接与部署管理页。
- **全模态适配器矩阵**（全部由 `@modalplane/adapters/descriptors` 发布能力描述）：
  - `openai-compatible.chat`（`text.generate`）：文本生成与对话；
  - `anthropic.messages` / `anthropic.vision`（`text.generate` / `image.describe`）：Anthropic 原生 `/v1/messages` 协议（`x-api-key`）；
  - `gemini.generate` / `gemini.vision` / `gemini.audio` / `gemini.video` / `gemini.image-generate`：Google Gemini 原生 `/v1beta/models/{model}:generateContent` 协议（`x-goog-api-key`，含原生音视频理解与生图）；
  - `mineru.v2`（`document.parse`）：MinerU v2 异步文档解析（PDF/Office/图片），支持 `waiting`/`resume` 轮询与提取图片自动入库及 Markdown URL 重写；
  - `openai-compatible.vision`（`image.describe`）：多图视觉理解；
  - `openai-compatible.image-generate`（`image.generate`）：文生图与带参考图的图生图；
  - `openai-compatible.transcription`（`audio.transcribe`）：OpenAI 兼容语音转写；
  - `funasr.batch`（`audio.transcribe`）：FunASR 批量转写（`POST /transcribe`，支持 SSE 分片与 WS VAD 实时转写）；
  - `funasr.stream`（`audio.transcribe`）：FunASR 原生 WebSocket（`2pass` / `online` / `offline`）实时流式转写；
  - `openai-compatible.audio-chat`（`audio.describe`）：音频多模态理解；
  - `openai-compatible.speech`（`audio.synthesize`）：WAV / MP3 语音合成（支持 SSE / WS 流式输出）；
  - `cosyvoice.preset`（`audio.synthesize`）：CosyVoice 3 全模式语音合成（`preset` 预置音色、`zero_shot` 零样本克隆、`instruct` 方言/情绪/语速指令、`cross_lingual` 跨语种与细粒度标签控制，支持长文本自动分句、自定义音色 ID、`warmup` 预热、采样率校验、16-bit PCM 拼接与 SSE / WS 实时流式播报）；
  - `breeze.tts`（`audio.synthesize`）：Breeze-TTS 2 全参数语音合成（Voice Design 自然语言音色设计、Voice Clone 参考音频克隆、Voice Direction 参考音频+指令控语气、行内 `[笑]`/`(laugh)` 副语言事件，支持单/双分支 CFG、`seed`、`maxNewTokens`、`temperature`、`topP`、`topK`、`doSample`、`repetitionPenalty`、`speaker` 与 SSE / WS 实时流式播报）；
  - `openai-compatible.video-frames`（`video.describe`）：基于 `ffmpeg`/`ffprobe` 隔离抽帧的视频理解；
  - `openai-compatible.video-generate`（`video.generate`）：异步远端视频生成（`waiting`/`resume` 轮询）；
  - `demo.echo`（`system.echo`）：仅通过 `ENABLE_DEMO_ADAPTER=true` 启用的非 AI 链路测试适配器。
- **独立管理后台侧边栏 + 在线模型管理 + OAuth 授权导入 + AES-256-GCM 凭据加密**：
  - 个人侧边栏严格只保留个人工作区功能；管理员可通过独立管理后台侧边栏（`/admin/tasks`、`/admin/assets`、`/admin/users`、`/admin/models`）跨账户巡检与管理全站任务（含产物预览/下载、代取消与删除）、全站资产、用户配额与角色（禁止自降级与降级最后一位管理员），并可一键返回个人工作台；
  - 管理员可在 `/admin/models` 通过 OAuth 2.1（PKCE + 动态客户端注册，兼容 Sub2API 网关）一键授权接入上游平台分组、自动签发专用加密密钥并批量导入全部模型能力，也可对任意已有连接点击「同步模型」；
  - 管理员也可手动新增/编辑/测试上游 API 连接与多模态部署，保存后即时生效，无需重启；
  - API Key 在服务端使用由 `BETTER_AUTH_SECRET` 派生的密钥通过 AES-256-GCM（绑定 `connectionId` AAD）加密存储，绝不回显给浏览器；
  - 同时兼容 `config/models.local.json` 静态只读部署配置。
- **PostgreSQL + Drizzle + pg-boss + Better Auth**：
  - 任务行与 `pg-boss` 作业同事务原子提交；支持 `waiting_remote` 远端任务恢复、执行令牌 fencing、HTTP `206 Range` 音视频流式播放与超时未完成上传清理；
  - 集成 Better Auth 官方 API Key 插件（`Authorization: Bearer mp_...`）与网页端「API 密钥」（`/keys`），提供 `/api/openapi` 中英双语 OpenAPI 3.1 规范、`/docs` Scalar 交互式文档、`/mcp` Streamable HTTP MCP 服务端（12 个工具与 2 个只读资源，支持预签名 URL 带外上传与下载）以及零依赖 Node CLI（`packages/cli/modalplane.mjs`）。

**后续规划**：S3 对象存储与分片续传、Unlimited-OCR vLLM 适配器、GPU/模型级并发调度与计费统计（见 [里程碑](docs/roadmap.md)）。

## 技术栈

| 职责 | 选型 |
|---|---|
| 前端 | React 19、Vite、Tailwind CSS 4、beUI（`motion`、`lucide-react`）、`react-markdown` |
| 请求/状态 | TanStack Query、React Router、React Hook Form、react-dropzone |
| API / 校验 | Hono、Zod |
| 认证 | Better Auth + Drizzle adapter（含 `user.role` 管理员角色与 OIDC SSO） |
| 数据与队列 | PostgreSQL、Drizzle ORM、`pg-boss` |
| 媒体与存储 | 私有本地流式存储、`file-type` 魔数校验、`ffmpeg` / `ffprobe` |
| 工程 | pnpm Workspaces、TypeScript、Vitest、Biome |

## 1. 本机开发

前提：Node 22.12+（推荐 Node 24）、pnpm 10.32.1、PostgreSQL（或 Docker Compose）、`ffmpeg`（仅 `video.describe` 需要）。

```bash
pnpm install
pnpm setup:local

docker compose up -d postgres
pnpm db:migrate          # SQL 迁移（含 0002_unified_multimodal_admin）+ pg-boss schema 与队列
pnpm user:create         # 首个用户自动设为 admin；后续可用 --admin 或 pnpm user:promote <email>
pnpm dev
```

打开 `http://localhost:5173` 登录。API 在 `http://localhost:3001`。

## 2. Docker 单机与 Coolify 部署

```bash
node scripts/init-env.mjs
docker compose up -d --build
docker compose exec api pnpm user:create
```

`Dockerfile` 已内置 `ffmpeg`，可直接使用 `video.describe` 抽帧能力。Coolify 部署继续使用 `compose.coolify.yaml`。

## 3. 模型配置（在线管理或配置文件）

1. **管理员在线配置（推荐）**：以管理员账号登录后进入侧栏“模型配置管理”（`/admin/models`），先添加服务连接（本地服务可用 `http://...`，外部服务强制 `https://`），测试连通性后再绑定适配器与模型名发布。
2. **配置文件模式**：编辑 `config/models.local.json`（参考 `config/models.example.json`），支持全部非 demo 适配器，并按输入槽位收窄限制；修改后重启 API 与 Worker。

## 4. 验证

```bash
pnpm lint             # Biome 校验
pnpm typecheck        # 全量 TypeScript 检查
pnpm test:core        # 无外部依赖的核心与存储 I/O 测试
pnpm test             # 协议、加解密、Range 与 Mock 适配器单元测试
pnpm build            # TypeScript + Vite 生产构建

# 独立测试库（切勿指向业务库）：
INTEGRATION_DATABASE_URL=postgresql://.../modalplane_test pnpm test:integration
```

## 文档

[架构](docs/architecture.md) · [API](docs/api.md) · [里程碑](docs/roadmap.md) · [验证记录](docs/verification.md) · [从 OcrPlane 迁移](docs/migration-from-ocrplane.md) · [上游来源](docs/upstream.md)
