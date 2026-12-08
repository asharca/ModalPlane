# 架构与边界

## 首版范围

首版是一条实际实现的应用链路，而不是完整模型平台：登录 → 选择启用部署 → 按输入槽提交文字/私有资产 → 创建任务（同一事务写入 pg-boss 作业）→ Worker → 结果资产 → 鉴权下载。

## 能力模型

能力是数据，不是代码分支。每个适配器在 `@modalplane/adapters/descriptors` 发布一个描述（descriptor）：

| 字段 | 含义 |
|---|---|
| `operation` | 默认能力，如 `audio.transcribe`；部署可以声明其它点分能力名 |
| `inputs` | 命名输入槽：`text`（`maxChars`）或 `asset`（`maxItems`、`mimeTypes`、`maxBytes`），以及是否必填 |
| `outputs` | 可能产出的产物类型：`text`、`json`、`document`、`image`、`audio`、`video` |
| `parameters` | Zod 参数 schema；API 用它校验并补默认值，模型目录以 JSON Schema 公开 |
| `replaySafe` | 重新执行是否不会造成重复费用或副作用 |
| `supportsCancel` | 执行中能否合作式取消 |
| `requiresConnection` | 是否需要 `baseUrl` + `apiKeyEnv` |

描述模块只含 Zod，不导入任何模型 SDK，API 与目录读取它不会加载适配器实现。

部署配置（`config/models.local.json`）选择一个适配器，并且**只能收窄**限制：未知输入槽、超过适配器上限的数值、不在适配器列表内的 MIME 类型、与槽类型不符的限制项都会在加载时报错，进程不会带着错误配置启动。禁用的条目同样会被校验。目录把描述与配置合并为冻结的 `Deployment`；公开 DTO 去掉 `adapter`、`replaySafe` 与 `connection`。

目录、API、Worker 和界面都只读取这些数据，不按适配器或能力名分支。唯一的例外是 Echo：它不能从配置文件启用，只能由 `ENABLE_DEMO_ADAPTER` 以保留 ID `demo-echo`（locality `demo`）加入。

输入按槽校验：每个输入必须属于已知槽且类型相符；文字槽最多一个值，去掉空白后不能为空且不超过 `maxChars`；资产槽最多 `maxItems` 个，资产必须归属当前账户、已 ready、MIME 在列表内、大小不超过 `maxBytes`；必填槽必须出现。输入保持请求中的顺序。

## 适配器契约

```ts
interface ModelAdapter {
  start(deployment, inputs, parameters, context): Promise<AdapterStep>;
  resume?(deployment, handle, context): Promise<AdapterStep>;
  cancel?(deployment, handle): Promise<void>;
}
```

- 资产输入以 `open()` 返回字节流，适配器拿不到存储 key 或文件路径。
- 产物通过 `context.emit({ kind, filename, mimeType, body })` 流式写入私有存储；`body` 可以是字节或异步字节流。Worker 校验文件名、MIME 形式、`kind` 必须在部署的 `outputs` 内、单任务最多 8 个产物、每个产物不超过 `MAX_UPLOAD_BYTES`。产物在任务成功的同一事务提交前对用户不可见。
- `start` 返回 `{ state: "completed", warnings }` 表示产物都已 emit；返回 `{ state: "waiting", handle, pollAfterSeconds }` 表示远端已接受任务。Worker 把 handle（JSON，≤16 KiB）持久化到 `tasks.remote_handle`，阶段设为 `waiting_remote`（状态仍为 `running`），并在同一事务里排一个延后 `pollAfterSeconds`（限制在 1–3600 秒）的后续作业，届时调用 `resume(handle)`。`waiting` 步骤不能同时 emit 产物。
- `resume` 对同一 handle 必须可以重复调用。`cancel` 是尽力而为的远端取消。
- 兼容 ASR 通过 SDK 的 `toFile` 读取输入流（SDK 会在发送前把文件收集到内存，受槽的 `maxBytes` 限制）；TTS 把响应体直接流入存储，只为校验 RIFF/WAVE 头保留前 12 字节。

## 依赖方向

`core` 不导入任何适配器；适配器实现 `ModelAdapter`。API 只依赖描述模块，不直接执行推理。Worker 消费任务的冻结配置，而不是调用时重新查当前默认模型；适配器查找函数作为依赖注入，测试可替换。

API、Worker 和 Web 都使用 TypeScript。首版统一 Node 24，暂不增加 Bun/Node 双运行时测试矩阵。UI 通过 `@asharca/ui/controls` 和 `@asharca/ui/workspace-sidebar` 引用，CSS 从包的样式入口导入。

## 队列：pg-boss

队列使用 PostgreSQL 内的 pg-boss 12，取代此前的 outbox 表 + 分发器 + Redis/BullMQ。

- **原子入队**：API 在创建任务的同一个数据库事务里通过 `boss.send(..., { db })` 写入作业（`sqlExecutor` 把 pg-boss 的语句交给 Drizzle 事务执行）。任务行与作业一起提交或一起回滚，不再需要 outbox 和分发轮询。
- **幂等**：重复请求命中 owner + Idempotency-Key 唯一约束，返回已有任务，不会再入队。
- **职责**：`pnpm db:migrate` 先执行 SQL 迁移，再以 `migrate: true` 启动 pg-boss 安装/升级其 schema 并建立队列，然后退出。API 只作为生产者启动（不做维护、不做定时、不迁移）。Worker 开启维护，以便检测失去心跳的作业。
- **队列选项**：任务队列 `heartbeatSeconds: 30`、`expireInSeconds: 6 小时`、死信队列 `modalplane-tasks-dead`。Worker 以 `localConcurrency = WORKER_CONCURRENCY`、`batchSize: 1` 拉取，并自动发送心跳。
- **重试**：`replaySafe` 的作业 `retryLimit: 3`（指数退避）。其余作业 `retryLimit: 1`——这一次重投**不是**重试付费调用，只用于让新 Worker 接管崩溃的作业：没有 handle 时判定为执行状态不明并失败（`PROVIDER_EXECUTION_UNCERTAIN`），有 handle 时继续 `resume`。
- **领取规则**（任务行锁内）：终态 → 跳过；`cancel_requested` → 若有 handle 先尽力远端取消，再确认 `canceled`；`queued` → `start`；`running` 且有 handle → 以新执行令牌 `resume`；`running` 无 handle → 可重放则重新开始，否则失败为 `PROVIDER_EXECUTION_UNCERTAIN`。
- **失败**：只有可重放且仍有重试次数时把任务放回 `queued` 并抛错让 pg-boss 退避重投；否则任务标记失败，作业正常结束。重试会清除旧 handle 并尽力取消对应远端作业。
- **死信**：pg-boss 放弃的作业（重试耗尽或心跳丢失）进入死信队列，Worker 把仍未结束的任务标记为 `WORKER_FAILED_UNCERTAIN` 并清空执行令牌。
- **停机**：Worker 收到信号后 `boss.stop({ graceful: true })` 等待进行中的处理，超时后 pg-boss 让作业失败并中止其 signal。

## 持久化与幂等

- 以 owner + Idempotency-Key 唯一约束识别重复请求，同键不同请求返回 409。
- 幂等键比较的是提交请求本身；同请求重放返回最初任务，即使模型配置后来变化。
- 不实现生成结果缓存：用户主动新建任务得到新的任务，不复用旧生成结果。
- 用户行锁串行化该账户的任务/资产配额检查与输入资产删除，避免检查与写入之间的竞争。
- 输出写入文件存储后，资产记录、产物关联与任务完成在同一数据库事务提交（含配额检查）。
- executionToken 防止旧 Worker 在失去执行权后覆盖新状态；Worker 每 750 ms 检查一次令牌与取消请求，并把 pg-boss 的作业 signal 一并传给适配器。远端执行状态不明时不再次调用付费接口。
- 文件与数据库不能组成分布式事务。写文件后崩溃可能留下孤儿；失去数据库提交确认时不冒险删除可能已被引用的文件。

## 取消语义

排队任务可以直接取消。正在运行且 `supportsCancel` 的部署支持合作式取消：先记录 cancel_requested，由 Worker 确认后 canceled。等待远端结果的任务收到取消请求时，API 会在同一事务立即投递一个作业，Worker 尽力调用适配器的远端取消后确认。

兼容 ASR/TTS 没有宣称远端取消能力，因此执行中取消返回 409。停止 HTTP 连接不等于远端推理停止；不能据此假装任务已被取消。

## 存储与输入安全

上传二进制直接流入私有临时文件，独立校验实际字节数、声明大小、最大大小和文件签名。任务只能引用已 ready 且归属自己的资产。

原始名字只作为元数据，内部文件路径使用随机 UUID。下载需要会话，并通过固定 Content-Disposition 和 nosniff 避免把上传内容当作站点脚本执行。文本结果用 React 文本预览，不执行上游 HTML。

当前是单主机共享卷实现，不是多节点对象存储。单文件默认上限 100 MiB，ASR 适配器上限 25 MiB；没有断点续传。

## 协议升级说明

迁移 `0001_pg_boss_remote_jobs` 删除 outbox 表、新增 `tasks.remote_handle`，并把迁移时仍处于 queued / running / cancel_requested 的旧协议任务标记为失败（`TASK_PROTOCOL_RETIRED`）：它们的作业留在已不再读取的 Redis 中，请求与部署快照也是旧格式。旧 Redis 数据可以在确认后自行删除。配置文件需改为新的适配器 ID 与 `inputs` 收窄格式（见 `config/models.example.json`），旧格式会在启动时被拒绝。

## 明确未完成的运维功能

- 上传中进程崩溃后的超时状态回收；目前需管理员核查，不能把上传中资产当作完成。
- 孤儿文件自动清理、历史数据保留策略和备份恢复演练（pg-boss 作业表随数据库一起备份）。
- 全局跨 Worker 的按模型/GPU 并发分组、优先级与费用限额。当前只有 Worker 并发和账户任务数上限。
- ASR/TTS 实际部署联调；未知兼容服务参数不能仅凭协议名称保证支持。目前没有实际使用 `waiting`/`resume` 的内置适配器，该路径只由测试适配器覆盖。
- 不可重放部署在 `resume` 时遇到瞬时错误会直接失败，而不是再次轮询。
- API Key、组织/团队权限、邮箱验证/恢复流程与生产日志平台。

上线前应完成上述与业务需要相关的边界、压测、威胁建模与集成验证。开发 Compose 的监听范围不代表完整生产安全配置。

## 数据迁移约定

SQL migration 与 Drizzle journal 已提交，均为人工审查 SQL，**没有伪造 drizzle-kit schema snapshot**。不要直接从缺失快照的基线执行普通自动差异生成。新增迁移先使用 `pnpm db:new-migration --name xxx` 建立自定义迁移，补充 SQL 并同步 schema.ts；未来接入经过验证的自动快照基线。pg-boss 自身的表位于 `pgboss` schema，由 pg-boss 按其版本迁移，不写入 Drizzle 迁移。
