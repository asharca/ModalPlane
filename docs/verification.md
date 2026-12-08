# 实施与验证记录

日期：2026-09-18。版本：`0.1.0-alpha.1`。

## 远端与原项目

- 已生成本地源码工程；本交付没有创建 `asharca/ModalPlane` GitHub 远端仓库。
- 已连接 GitHub 的可调用操作不包含仓库创建；准确查询目标仓库返回 404。这不等同于在整个 GitHub 上证明仓库不存在。
- 没有修改、推送或迁移 `asharca/OcrPlane`、`asharca/ui` 的任何内容。
- `scripts/publish-github.sh` 供所有者在本机已登录 GitHub CLI 后执行。默认私有，拒绝覆盖已有仓库或更换已有 origin。

## 已实际执行

| 检查 | 结果 | 范围 |
|---|---|---|
| Node 原生离线测试 | **35 通过，0 失败，0 跳过** | 领域边界、状态、幂等指纹、真实临时文件流式 I/O、不可覆盖存储、本地初始化、发布脚本安全参数 |
| 纯模块严格 TypeScript 检查 | **通过** | `core/types.ts`、`core/policy.ts`、`core/fingerprint.ts`、`storage/local.ts` |
| TypeScript / TSX 语法解析 | **44 个文件，0 语法错误** | 全部当前 TypeScript 源码与测试；不是全项目类型检查 |
| Shell / Node 脚本语法 | **通过** | 发布、初始化和依赖安装脚本 |
| JSON / YAML 解析 | **通过** | 包清单、配置、初始迁移 journal、Compose 和 CI 等 |

执行环境实际为 Node **22.16.0**，可用全局 TypeScript **5.8.3**。部署配置推荐 Node 24，工程依赖配置 TypeScript 5.9；没有把检查机版本说成完整目标运行环境。

发布脚本测试采用隔离目录中的**模拟 `gh`**：验证错误账户、已有仓库的拒绝行为以及 `--private --push` 参数。模拟测试没有访问 GitHub，也不证明真实远端已经创建。

测试没有使用真实模型凭据，也没有产生推理费用。

## 尚未执行或验证

此环境无法解析 npm registry 域名，未下载项目依赖。因此以下内容仍待在联网开发环境或 GitHub CI 中验证：

- 首次依赖解析和真实 `pnpm-lock.yaml` 生成；`@asharca/ui@0.2.3` 在 npm 的实际发布可用性。
- 整个工程 `pnpm typecheck`、`pnpm lint`、`pnpm test` 与 `pnpm build`。
- PostgreSQL 迁移、Better Auth 登录和完整鉴权行为的数据库集成测试。
- Redis / BullMQ 入队、Worker 恢复和真实端到端任务执行。
- 浏览器视觉、键盘交互、响应式布局、音频播放和文件下载兼容性。
- Docker 镜像构建、Compose 启动。
- ASR、TTS 真实部署连接与输出质量；OCR、视觉、视频与生成模型尚未实现。

**语法解析不能代替类型检查；纯模块测试不能代替集成测试；编写了 CI 不代表 CI 通过。**

## 复现顺序

```bash
# 无业务依赖（Node 22.16+，发布脚本测试还需要 bash、git）
node --experimental-strip-types --test tests/offline/*.test.mjs

# 联网环境，使用 packageManager 指定的 pnpm
node scripts/install.mjs
pnpm typecheck
pnpm test
pnpm build

# 可选格式检查与修复后再提交
pnpm lint
pnpm format

# 独立数据库，不能指向业务库
INTEGRATION_DATABASE_URL=postgresql://.../modalplane_test \
INTEGRATION_REDIS_URL=redis://localhost:6379/15 \
pnpm test:integration
```

集成测试已编写认证、账户隔离、Origin 校验、幂等冲突、文件签名、outbox 和 Redis → Echo → 结果下载用例。未传集成环境变量时会跳过；CI 显式提供独立测试服务和变量。

## 使用边界

这是开始实施后的可继续开发基础版，不是已验收生产系统。生产前至少补齐部署级并发限制、队列/数据库故障恢复验证、上传中断清理、监控、完整安全测试、依赖锁与模型协议合同测试。详情见 `architecture.md` 和 `roadmap.md`。
