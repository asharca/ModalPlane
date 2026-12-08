# ModalPlane

**多模态内容理解与生成工作台。** 输入文字或文件，选择平台已启用的模型，执行任务并保存可复用产物。

> 当前为 `0.1.0-alpha.1` 开发基础版，不是完整上线版本。
> 已有实现与未验证部分见 [验证记录](docs/verification.md)。**本交付没有创建 GitHub 远端仓库，也没有宣称 CI 已通过。**

## 已写入的实现

- React 工作台：认证页、能力选择、输入表单、模型目录、任务列表/详情、资产列表。
- 使用你的 **`@asharca/ui@0.2.3`** 控件与 `WorkspaceSidebar`，没有复制组件库。
- Hono API + Better Auth 会话认证，文件与任务按账户授权。
- PostgreSQL + Drizzle；任务创建和 outbox 写入处于同一事务。
- BullMQ + Redis 独立 Worker；稳定 job ID、执行尝试、状态记录与旧执行结果隔离。
- 私有本地存储：有界流式上传、实际字节计数、服务端 SHA-256、文件签名探测、鉴权下载。
- 请求幂等键、输入兼容校验、基本文件/活跃任务配额、任务取消。
- Echo 链路测试适配器；兼容音频转写和 TTS 的适配器代码（真实服务尚未联调）。

**尚未实现**：MinerU/Unlimited-OCR 迁移、旧 OCR API 兼容、API Key 管理、S3 与分片续传、视频推理、图像/视频生成、在线模型管理、GPU 调度、完整计量计费。未接入的能力在界面显示“未接入”，不可提交。

## 技术栈

| 职责 | 复用的库 |
|---|---|
| 前端 | React 19、Vite、Tailwind CSS 4、@asharca/ui |
| 请求/状态 | TanStack Query、React Router、React Hook Form、react-dropzone |
| API / 校验 | Hono、Zod |
| 认证 | Better Auth + 官方 Drizzle adapter |
| 数据 | PostgreSQL、Drizzle ORM |
| 异步执行 | BullMQ、Redis |
| 兼容音频协议 | 官方 OpenAI JS SDK，仅作为可配置协议客户端 |
| 工程 | pnpm Workspaces、TypeScript、Vitest、Biome |

API 和 Worker 首版统一以 Node 24 运行，减少跨运行时验证面；Hono 与核心协议没有绑定 Bun 特有接口。这是对原方案的一个明确收敛，而不是重写业务逻辑为另一门语言。

## 1. 创建 GitHub 私有仓库

在已登录 `asharca` 的本机 GitHub CLI 环境中：

```bash
bash scripts/publish-github.sh
```

脚本创建 **`asharca/ModalPlane` 私有仓库**并推送当前分支；遇到已存在仓库、错误账户、现有 origin 或未提交修改会停止，不覆盖，也不 force push。

本交付环境没有可用的“新建仓库”连接操作，脚本未在你的 GitHub 账户上执行。

## 2. 本机开发

前提：Node 24、pnpm 10.32.1、Docker Compose。首次安装需要可访问 npm registry。

```bash
corepack enable
corepack prepare pnpm@10.32.1 --activate
node scripts/install.mjs
pnpm setup:local

docker compose up -d postgres redis
pnpm db:migrate
pnpm user:create
pnpm dev
```

打开 `http://localhost:5173`，用 `user:create` 输出的账户密码登录。API 在 `http://localhost:3001`。API 和 Worker 都从仓库根目录启动并共享 `.data/assets`。

默认只启用显式标注为非 AI 的 **Pipeline Echo**：它验证登录、任务提交、队列、Worker、资产保存与下载，不会假装调用任何模型。

`pnpm setup:local` 只在 `.env` 不存在时生成随机凭据，不覆盖已有配置。注册默认关闭；管理员使用 `pnpm user:create` 创建本地账户。开发环境可以显式设置 `ALLOW_SIGN_UP=true`。

**依赖锁说明：** 交付时 npm DNS 不可达，无法生成真实 `pnpm-lock.yaml`。首次 `node scripts/install.mjs` 会解析依赖并生成锁文件；请审查并提交。锁文件存在后脚本始终使用 frozen 安装。不要用宽松 peer 检查掩盖 `@asharca/ui` 与 assistant-ui 的版本冲突。

## 3. Docker 单机开发栈

```bash
# node scripts/install.mjs 并非生成环境文件的前提；setup 脚本仅依赖 Node 内置模块。
node scripts/init-env.mjs
docker compose up -d --build
# 在容器中建立账户：
docker compose exec api pnpm user:create
```

打开 `http://localhost:3001`。Compose 在容器中使用内部 PostgreSQL/Redis 地址，API 与 Worker 共享资产卷。

Docker 构建会执行 typecheck 和 Web build；未通过时不会把失败构建当作可运行镜像。提供的 Compose 只绑定本机回环端口，**不是互联网生产配置**。

容器内 `127.0.0.1` 不是宿主机模型服务。使用实际可路由的服务地址，例如同一 Compose 网络的服务名；不要照搬模型示例地址。

## 4. 接入真实音频服务

修改 `config/models.local.json` 中的模型部署（该文件不进入 Git）：

```json
{
  "id": "local-asr",
  "name": "本地语音转写",
  "adapter": "compatible.asr",
  "model": "实际服务暴露的模型名",
  "revision": "固定模型或镜像版本",
  "locality": "local",
  "enabled": true,
  "baseUrl": "http://实际服务地址:8000/v1",
  "apiKeyEnv": "COMPATIBLE_API_KEY",
  "maxInputBytes": 26214400,
  "maxTextChars": 4000
}
```

配置文件外层是数组，参照 `config/models.example.json`。凭据只放 `.env` 的 `COMPATIBLE_API_KEY`。API 与 Worker 必须使用同一份凭据环境；保存后重启它们。

- `compatible.asr` 要求服务实现 `/audio/transcriptions`，接受 multipart 音频并返回 `{ "text": "..." }`。
- `compatible.tts` 要求服务实现 `/audio/speech`，支持配置中的音色和语速，按请求返回 WAV。不是所有“兼容”服务都支持这些参数。
- 当前适配器不会虚构转写时间戳、说话人分离或执行中取消能力。
- 外部服务连接必须使用 HTTPS；凭据和服务地址不会出现在公开模型 DTO 中。
- SDK 自动重试关闭，远端任务默认不可自动重放。出现不确定执行错误时由管理员核查，避免重复费用。

## 5. 验证

```bash
pnpm test:core        # 无业务依赖的真实核心/文件 I/O 测试
pnpm typecheck       # 需要完成依赖安装
pnpm test            # Zod/配置边界测试
pnpm build

# 单独准备名为 modalplane_test 的测试数据库，不要指向业务库。
INTEGRATION_DATABASE_URL=postgresql://.../modalplane_test \
INTEGRATION_REDIS_URL=redis://localhost:6379/15 \
pnpm test:integration
```

CI 配置包含独立 PostgreSQL/Redis 服务、认证与权限测试、outbox、Echo Worker 和下载链路测试。**这些配置的存在不代表它们已经在本交付环境运行。**

## 目录

```text
apps/api       Hono + Better Auth
apps/worker    BullMQ + outbox dispatcher
apps/web       React + @asharca/ui
packages/core       类型、Zod 协议、领域校验
packages/database   Drizzle schema 与首个 SQL migration
packages/storage    私有本地流式存储
packages/runtime    环境、部署目录与队列连接
packages/adapters   Echo / 兼容 ASR / TTS
```

## 文档

[架构](docs/architecture.md) · [里程碑](docs/roadmap.md) · [API](docs/api.md) · [验证记录](docs/verification.md) · [从 OcrPlane 迁移](docs/migration-from-ocrplane.md) · [上游来源](docs/upstream.md)

## 授权

尚未替项目所有者选择开源许可证。`package.json` 中各工作区为 private，发布脚本默认私有仓库。依赖保留各自许可证；`@asharca/ui` 为独立引用，没有把它的 MIT 许可证套用到整个新项目。
