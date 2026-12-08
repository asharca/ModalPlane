# 实施里程碑

## P0 / P1 — 基础架构与队列重构（已完成）

- [x] 建立 Monorepo（`core`, `database`, `storage`, `runtime`, `adapters`, `api`, `worker`, `web`）。
- [x] Better Auth + Drizzle 会话认证与 OIDC SSO 支持。
- [x] 能力即数据：`AdapterDescriptor` 发布输入槽、输出类型与参数 schema，配置只可收窄限制。
- [x] PostgreSQL + `pg-boss` 原子入队，移除 Redis 与 outbox。
- [x] 私有流式上传、魔数检测、不可覆盖不可变产物、执行令牌 fencing。

## P2 — 统一多模态能力与管理员控制台（已完成）

- [x] 全模态输入/输出适配器矩阵：`text.generate`、`document.parse`（`mineru.v2` 异步轮询与提取图片入库）、`image.describe`、`image.generate`（文生图/图生图）、`audio.transcribe`、`audio.describe`、`audio.synthesize`（WAV/MP3）、`video.describe`（FFmpeg 隔离抽帧）、`video.generate`（异步轮询）。
- [x] 管理员在线模型管理（`/api/v1/admin/*` 与 `/admin/models`）：AES-256-GCM 加密凭据、连通性测试、混合目录热合并。
- [x] 超时未完成上传资产与孤儿 `.part` 文件定期回收。
- [x] HTTP `206 Range` 流式下载与终态任务删除。
- [x] Better Auth 官方 API Key 插件接入、`/keys` 密钥管理页面及 `/api/openapi` + `/docs` Scalar 交互式文档。

## P3 — beUI 界面全面重构（已完成）

- [x] 基于 `https://asharca.github.io/ui/llms.txt` 引入 beUI 组件与明暗主题体系。
- [x] `WorkspaceShell` + `WorkspaceSidebar` + `WorkspaceTabBar` + `CommandPalette`（`⌘K`）工作区壳层。
- [x] 统一多模态工作台、可筛选任务中心、富媒体任务详情（Markdown/JSON/灯箱画廊/音视频播放器/结果复用）、网格与列表资产库、模型目录与管理员配置台。

## P4 — 后续增强计划

- [ ] `unlimited-ocr` vLLM 适配器与 Poppler PDF 栅格化。
- [ ] S3 兼容对象存储与分片断点续传。
- [ ] 按模型/GPU 资源池的全局并发限制、费用限额与用量统计看板。
- [ ] ComfyUI 自定义工作流适配器与历史 OcrPlane 数据导入脚本。
