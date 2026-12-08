# 上游来源与选型核对

核对日期：2026-09-18。本文记录实现依据，不声称这些库是热度排名第一。

- 用户 UI 库： https://github.com/asharca/ui
  - README、package.json、WorkspaceSidebar.tsx 已通过 GitHub 连接读取。
  - package.json 声明 0.2.3；React/ReactDOM 19.2.4、assistant-ui 0.15.20 按该仓库要求固定。
  - CSS 使用 @import "@asharca/ui/styles.css"，避免只导入组件而漏掉 Tailwind 扫描。
  - 该 npm 版本是否能实际安装，仍需在联网环境验证；没有绕过 peer 校验，也没有伪造 npm 锁文件。
- Better Auth Hono 集成： https://better-auth.com/docs/integrations/hono
- Better Auth Drizzle 适配器： https://better-auth.com/docs/adapters/drizzle
- Better Auth 数据库模型： https://better-auth.com/docs/concepts/database
- Drizzle PostgreSQL： https://orm.drizzle.team/docs/get-started-postgresql
- pg-boss（PostgreSQL 任务队列）： https://pgboss.io 与 https://github.com/timgit/pg-boss ；队列选项按已安装的 pg-boss 12.41 类型声明核对。
- TanStack Query： https://tanstack.com/query/latest/docs/framework/react/overview
- 官方 JS SDK： https://github.com/openai/openai-node

实现使用这些库的公开入口，不复制第三方库实现。模型兼容性、许可证和显存要求仍需对具体模型/权重/服务版本逐项验证。
