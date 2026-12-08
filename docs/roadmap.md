# 实施里程碑

状态说明：下面“代码已有”不等于已经通过完整安装、构建和部署验证。

## P0 / P1 — 本次已写入

- [x] 建立 Monorepo，并推送到私有仓库 `asharca/ModalPlane`。
- [x] 定义 Operation、Input、Deployment、Task、ResultOutput。
- [x] 复用 @asharca/ui；构建登录、工作台、模型、任务、资产页面。
- [x] Better Auth + Hono 会话认证代码。
- [x] Drizzle/PostgreSQL schema 与迁移。
- [x] 私有流式文件上传、签名探测与授权下载。
- [x] 请求幂等、任务/资产授权、独立 Worker、执行 fencing。
- [x] 显式非 AI Echo 适配器。
- [x] ASR/TTS 兼容协议适配器代码。
- [x] 无外部依赖的核心/文件 I/O 测试实际运行。
- [ ] 安装 npm 依赖、生成真实锁文件并提交。
- [ ] 完整类型检查、Web build、Vitest 和 PostgreSQL 集成测试实际运行。
- [ ] 与真实音频服务联调。

## P1.2 — 扩展层重构（代码已写入，尚未运行检查）

- [x] 能力即数据：适配器描述（输入槽、产物类型、Zod 参数、replaySafe、取消、连接要求），部署配置只能收窄限制。
- [x] 多命名输入与按槽校验；资产输入以流打开，产物通过 emit 流式写入存储。
- [x] 远端异步任务：`waiting` handle 持久化、`waiting_remote` 阶段、延后作业 `resume`、Worker 重启后继续。
- [x] Redis/BullMQ + outbox 替换为 pg-boss，任务与作业同一事务写入；死信队列处理放弃的作业。
- [x] 迁移 0001：删除 outbox、增加 remote_handle、旧协议进行中任务以 TASK_PROTOCOL_RETIRED 失败。
- [ ] typecheck / 单元 / 集成测试在本次改动后实际运行。
- [ ] 在已有数据的库上演练迁移 0001 与 pg-boss schema 安装。
- [ ] 第一个真实使用 `waiting`/`resume` 的适配器（目前只有测试适配器走这条路径）。

## P1.1 — 投入试用前

- [ ] 修复依赖安装、类型检查和集成测试发现的问题。
- [ ] UI 浏览器/可访问性和 375px、1440px 响应式检查。
- [ ] 上传超时回收与孤儿文件清理。
- [ ] API Key 采用 Better Auth 官方插件，而不是自行实现另一套令牌认证。
- [ ] 模型连接配置 UI、只写凭据存储与审计。

## P2 — 迁移 OcrPlane

- [ ] 在迁移时再次读取并固定 asharca/OcrPlane 的提交。
- [ ] 将 ParseResult 从 MinerU 客户端依赖中提取为独立 document result 协议。
- [ ] 迁入 MinerU/Unlimited-OCR，保留坐标、页面、图片、表格、公式。
- [ ] 新旧相同样本文档回归测试。
- [ ] 旧 /api/parse 与 CLI 兼容入口。
- [ ] 幂等历史数据导入脚本、用户与凭据迁移策略及回滚演练。

## P3 / P4 — 音视频理解

- [ ] 转写时间段、字幕、可选说话人区分按真实能力发布。
- [ ] FFmpeg 隔离预处理；帧采样、音轨提取和资源限制。
- [ ] 原生视频适配器与固定组合流程。
- [ ] 时间线定位、原文/画面描述/总结区分。

## P5 — 生成

- [ ] ComfyUI 适配器、经过验证的模型及工作流版本。
- [ ] ComfyUI 远端任务接入 `waiting`/`resume`/`cancel`；提交未知状态处理、结果回收。
- [ ] 图像、短视频产物；资产复用。

## P6 — 扩展

- [ ] S3 适配器和分片/续传（使用 AWS SDK/Uppy，避免自建完整上传协议）。
- [ ] 按模型/GPU 资源池调度、用量统计。
- [ ] SDK/CLI/MCP；先固定流程，再决定是否需要可视化 DAG 编辑器。
