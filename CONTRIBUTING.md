# 贡献指南

感谢你关注并参与 ModalPlane 的建设！无论你是修复缺陷、新增多模态适配器、完善界面体验，还是补充文档与测试，都欢迎提交 Issue 或 Pull Request。

## 1. 本地开发环境

- Node.js 22.12+（推荐 Node.js 24）
- pnpm 10.32.1
- PostgreSQL 17（可通过 `docker compose up -d postgres` 启动）
- `ffmpeg` / `ffprobe`（仅运行 `video.describe` 抽帧能力与相关单元测试时需要）

```bash
pnpm install
pnpm setup:local          # 生成随机本地凭据写入 .env（已被 Git 忽略）
docker compose up -d postgres
pnpm db:migrate
pnpm user:create          # 首个用户自动设为管理员
pnpm dev
```

## 2. 架构与代码边界

提交改动前请先阅读 [docs/architecture.md](docs/architecture.md) 与 [AGENTS.md](AGENTS.md)：

- **能力即数据**：多模态能力通过 `@modalplane/adapters/descriptors` 以 Zod schema 声明，前端禁止写死品牌名分支逻辑。
- **凭据与端点隔离**：上游服务地址、环境变量名与加密密钥永不下发至浏览器或任务请求体。
- **禁止自动重试不确定付费请求**：远端请求超时或中断时标记为不确定状态并停止重放。
- **中文化默认**：面向用户的界面文案与文档默认使用简体中文。
- **严禁泄露敏感信息**：不要在代码、测试、Issue 或 PR 中粘贴 API 密钥、密码、会话令牌、内网 IP 或真实私有文件内容。

## 3. 提交前必须通过的检查

```bash
pnpm format               # Biome 格式化
pnpm lint                 # Biome 静态检查
pnpm typecheck            # 全量 TypeScript 类型检查
pnpm test:core            # 无外部依赖的核心与存储 I/O 测试
pnpm test                 # 单元测试（协议、加解密、适配器与 CLI）
pnpm build                # TypeScript + Vite 生产构建

# 若配置了独立 PostgreSQL 测试库（切勿指向业务库）：
INTEGRATION_DATABASE_URL=postgresql://.../modalplane_test pnpm test:integration
```

## 4. Commit 与 Pull Request 规范

- Commit 标题遵循 [Conventional Commits](https://www.conventionalcommits.org/)：`type[(scope)][!]: 描述`，类型保持英文，描述使用中文（例如 `feat(adapters): 新增某协议语音适配器`）。
- 一次 PR 聚焦单一主题；若涉及数据库变更，请提供增量 SQL 迁移文件并说明兼容性与回滚注意。
- 涉及可见 UI 变更时，建议附上前/后对比或效果截图，确保无敏感信息暴露。

## 5. 开源协议

向 ModalPlane 提交的所有贡献均视为同意按项目根目录的 [Apache License 2.0](LICENSE) 发布。
