# 实施与验证记录

日期：2026-12-08。

## 已实际执行的检查

| 检查 | 结果 | 范围 |
|---|---|---|
| `pnpm lint`（Biome） | **0 错误** | 全部工作区自有源码与测试（上游拉取的 beUI 源码目录在 `biome.json` 中单独豁免） |
| `pnpm typecheck` | **0 错误** | `apps/api`、`apps/worker`、`apps/web`、`packages/*`、`scripts/*`、`tests/*` |
| `pnpm test:core` | **39 通过，0 失败，0 跳过** | 本地初始化、任务状态机、取消语义、输入校验、规范指纹、流式存储 I/O 与防覆盖 |
| `pnpm test`（Vitest） | **48 通过，0 失败，0 跳过** | `protocol.test.ts`（42 项：边界校验、10 个适配器描述、混合目录、AES-256-GCM 凭据加解密、HTTP Range 解析）与 `adapters.test.ts`（6 项：本机 `node:http` mock 服务验证 chat/vision/audio-chat/speech/image-generate/video-generate/mineru.v2，以及 `ffmpeg` 生成 1 秒测试 MP4 验证 `video-frames` 抽帧） |
| `pnpm build` | **通过** | `tsc --noEmit` + Vite 生产构建 |
| `pnpm test:integration` | **14 通过，0 失败** | 独立 PostgreSQL 测试库 `modalplane_test`：认证隔离、Origin 校验、事务入队与回滚、流式上传与 MIME 探测、取消、`waiting/resume` 恢复、Worker 执行 Echo、HTTP `Range` 206/416、管理员角色与在线连接/部署热合并、终态任务删除 |
| 浏览器 UI 实测 | **通过（0 控制台错误）** | 连接独立测试库 `modalplane_test` 在桌面 `1440×900` 与移动端 `375×812` 验证登录页、beUI `WorkspaceShell` / `WorkspaceSidebar` / `WorkspaceTabBar` / `CommandPalette`、Echo 任务提交流程、结果下载与复用、任务中心、资产库、模型目录、管理员 `/admin/models` 弹窗与明暗主题切换 |

## 外部与未覆盖边界

- 本次没有修改外部 `/home/ashark/Code/personal/OcrPlane` 或 `/home/ashark/Code/personal/ui` 仓库。
- OpenAI 兼容文本/视觉/语音/图像/视频与 MinerU v2 适配器已通过本机 `node:http` 模拟服务端点及真实 `ffmpeg` 抽帧测试，**未使用真实付费云端凭据或在线生产 MinerU 实例联调**。
- `tests/integration/api.test.ts`、管理员在线模型管理与浏览器端测试均在独立隔离测试库 `modalplane_test` 上运行并已清理测试数据，未改动本机业务库。
