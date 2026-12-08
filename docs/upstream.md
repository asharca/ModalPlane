# 上游来源与选型核对

- **beUI 组件库**：`https://asharca.github.io/ui/llms.txt`（通过公开组件注册表 `https://asharca.github.io/ui/r/{slug}/detail.json` 引入源码组件与设计 Token，未修改外部 `asharca/ui` 仓库）。
  - 依赖 `motion`、`clsx`、`tailwind-merge`、`lucide-react`；针对 Vite SPA 使用 `apps/web/src/lib/theme.tsx` 替换 `next-themes`。
- **OcrPlane 参考实现**：只读参考本地 `OcrPlane` 仓库的 MineRU v2 协议、FFmpeg 视频抽帧隔离参数、AES-256-GCM 加密信封及统一工作台能力矩阵，未改动外部 `asharca/OcrPlane` 仓库。
- **Better Auth**：`1.7.5` + `@better-auth/drizzle-adapter` + `genericOAuth`。
- **Drizzle ORM + PostgreSQL + pg-boss**：`drizzle-orm` `0.45.2`、`pg-boss` `12.41.0`。
- **OpenAI 官方 Node SDK / 兼容协议**：`openai` JS SDK 与标准 HTTP 兼容客户端。
- **Markdown 安全渲染**：`react-markdown` + `remark-gfm`（默认禁止原始 HTML 注入）。
