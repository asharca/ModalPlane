import type {
  ApiKeySnapshot,
  CreatedApiKeySnapshot,
  PublicDeployment,
} from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  KeyRound,
  Plus,
  Terminal,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { ConfirmModal, Empty, ErrorNotice, Loading, PageHeading } from "@/components/common.tsx";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { Button } from "@/components/motion/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { formatTime, jsonRequest, message, request } from "@/lib/api.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

export function Keys() {
  const user = useUser();
  const client = useQueryClient();
  const toast = useToast();

  const [name, setName] = useState("");
  const [createdKey, setCreatedKey] = useState<CreatedApiKeySnapshot | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeySnapshot | null>(null);

  const keysQuery = useQuery({
    queryKey: ["api-keys", user.id],
    queryFn: ({ signal }) => request<{ items: ApiKeySnapshot[] }>("/api/v1/api-keys", { signal }),
  });

  const modelsQuery = useQuery({
    queryKey: ["models", user.id],
    queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }),
  });

  const createKey = useMutation({
    mutationFn: (keyName: string) =>
      jsonRequest<CreatedApiKeySnapshot>(
        "/api/v1/api-keys",
        keyName.trim() ? { name: keyName.trim() } : {},
      ),
    onSuccess: async (created) => {
      setCreatedKey(created);
      setShowKey(false);
      setName("");
      toast.success("API 密钥已创建", "请立即复制保存，页面刷新后将不再展示完整密钥。");
      await client.invalidateQueries({ queryKey: ["api-keys", user.id] });
    },
    onError: (err) => toast.error("创建失败", message(err)),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => request<void>(`/api/v1/api-keys/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setRevokeTarget(null);
      toast.success("已吊销密钥", "该 API 密钥已立即失效。");
      await client.invalidateQueries({ queryKey: ["api-keys", user.id] });
    },
    onError: (err) => toast.error("吊销失败", message(err)),
  });

  const origin = typeof window === "undefined" ? "https://mp.example.com" : window.location.origin;
  const credentialPlaceholder = createdKey?.key ?? "$MODALPLANE_API_KEY";

  const models = modelsQuery.data?.items ?? [];
  const sampleTextModel = models.find((m) => m.operation === "text.generate")?.id ?? "qwen4-chat";
  const sampleDocModel =
    models.find((m) => m.operation === "document.parse")?.id ?? "mineru-doc-parse";

  const sampleTtsModel =
    models.find((m) => m.operation === "audio.synthesize")?.id ?? "cosyvoice-tts";
  const sampleAsrModel =
    models.find((m) => m.operation === "audio.transcribe")?.id ?? "funasr-transcribe";
  const wsOrigin = origin.replace(/^http/, "ws");

  const snippets = useMemo(
    () => ({
      models: [
        `curl -sS "${origin}/api/v1/models" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}"`,
      ].join("\n"),
      text: [
        `curl -sS -X POST "${origin}/api/v1/tasks" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        '  -H "Content-Type: application/json" \\',
        '  -H "Idempotency-Key: demo_req_000000000001" \\',
        `  -d '{`,
        `    "operation": "text.generate",`,
        `    "deploymentId": "${sampleTextModel}",`,
        '    "inputs": [{ "slot": "text", "type": "text", "text": "用三句话介绍 ModalPlane。" }],',
        '    "parameters": { "temperature": 0.7 }',
        `  }'`,
      ].join("\n"),
      upload: [
        "# 1) 申请上传槽位",
        `UPLOAD=$(curl -sS -X POST "${origin}/api/v1/uploads" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        '  -H "Content-Type: application/json" \\',
        '  -d \'{"filename":"report.pdf","byteSize":102400}\')',
        'ASSET_ID=$(echo "$UPLOAD" | jq -r .asset.id)',
        "",
        "# 2) 发送原始二进制内容",
        `curl -sS -X PUT "${origin}/api/v1/uploads/\${ASSET_ID}/content" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        '  -H "Content-Type: application/octet-stream" \\',
        "  --data-binary @report.pdf",
        "",
        "# 3) 提交多模态任务并轮询 /api/v1/tasks/{id}",
        `curl -sS -X POST "${origin}/api/v1/tasks" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        '  -H "Content-Type: application/json" \\',
        '  -H "Idempotency-Key: doc_parse_0000000001" \\',
        `  -d "{\\"operation\\":\\"document.parse\\",\\"deploymentId\\":\\"${sampleDocModel}\\",\\"inputs\\":[{\\"slot\\":\\"document\\",\\"type\\":\\"asset\\",\\"assetId\\":\\"\${ASSET_ID}\\"}]}"`,
      ].join("\n"),
      python: [
        "import os, time, uuid, requests",
        "",
        `BASE = "${origin}"`,
        'HEADERS = {"Authorization": f"Bearer {os.environ[\'MODALPLANE_API_KEY\']}"}',
        "",
        "# 提交文本任务",
        'res = requests.post(f"{BASE}/api/v1/tasks", headers={',
        '    **HEADERS, "Idempotency-Key": uuid.uuid4().hex',
        "}, json={",
        '    "operation": "text.generate",',
        `    "deploymentId": "${sampleTextModel}",`,
        '    "inputs": [{"slot": "text", "type": "text", "text": "你好，请做个简短自我介绍"}],',
        "}).json()",
        'task_id = res["task"]["id"]',
        "",
        "# 轮询直至完成",
        "while True:",
        '    detail = requests.get(f"{BASE}/api/v1/tasks/{task_id}", headers=HEADERS).json()',
        '    if detail["status"] in ("succeeded", "failed", "canceled"):',
        "        print(detail)",
        "        break",
        "    time.sleep(2)",
      ].join("\n"),
      mcp: [
        "// 客户端 MCP 配置示例（适用于 Cursor / Claude Code / Antigravity 等 Streamable HTTP 客户端）",
        JSON.stringify(
          {
            mcpServers: {
              modalplane: {
                url: `${origin}/mcp`,
                headers: {
                  Authorization: `Bearer ${credentialPlaceholder}`,
                },
              },
            },
          },
          null,
          2,
        ),
        "",
        "# 已提供工具（12 个）与只读资源（2 个）：",
        "# - 账户与模型：get_account_info, list_models, modalplane://models, modalplane://account",
        "# - 私有资产与带外传输：create_upload_slot（大文件预签名直传 URL）, upload_asset（小文件内联）, list_assets, read_asset（含 presignedDownloadUrl）, delete_asset",
        "# - 多模态任务：submit_task（可选 waitSeconds 等待终态）, list_tasks, get_task, cancel_task, delete_task",
      ].join("\n"),
      cli: [
        "# 零依赖 Node 22+ CLI（仓库内 packages/cli/modalplane.mjs 或 ToolPlane 插件 modalplane-cli）",
        `export MODALPLANE_BASE_URL="${origin}"`,
        `export MODALPLANE_API_KEY="${credentialPlaceholder}"`,
        "",
        "# 1) 查看账户配额与可用模型",
        "node packages/cli/modalplane.mjs models --json",
        "",
        "# 2) 直接流式上传本地文件并执行多模态任务（自动等待终态并下载产物到目录）",
        "node packages/cli/modalplane.mjs run document.parse \\",
        `  --deployment ${sampleDocModel} \\`,
        "  --file document=./report.pdf \\",
        "  --save-dir ./out-report \\",
        "  --json",
      ].join("\n"),
      streaming: [
        "# 1) 流式 TTS（SSE 分块返回 base64 PCM/音频）",
        `curl -N -sS -X POST "${origin}/api/v1/stream/tts" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        '  -H "Content-Type: application/json" \\',
        `  -d '{"deploymentId":"${sampleTtsModel}","text":"你好，欢迎体验流式语音合成。"}'`,
        "",
        "# 2) 流式 TTS（原始二进制流输出，适合直接管道播放）",
        `curl -sS -X POST "${origin}/api/v1/stream/tts" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        '  -H "Content-Type: application/json" \\',
        `  -d '{"deploymentId":"${sampleTtsModel}","text":"你好，正在实时输出 PCM 流。","format":"binary"}' > speech.pcm`,
        "",
        "# 3) 流式 ASR（SSE 分段返回 WAV 转写或原生 FunASR 2pass）",
        `curl -N -sS -X POST "${origin}/api/v1/stream/asr" \\`,
        `  -H "Authorization: Bearer ${credentialPlaceholder}" \\`,
        `  -F "deploymentId=${sampleAsrModel}" -F "file=@sample.wav" -F "chunkSeconds=20"`,
        "",
        `# 4) WebSocket 双向实时语音端点（支持 Authorization: Bearer 鉴权）`,
        `#    TTS: ${wsOrigin}/api/v1/ws/tts  (start -> text -> flush / cancel / end)`,
        `#    ASR: ${wsOrigin}/api/v1/ws/asr  (start -> PCM16 二进制帧 -> commit / end)`,
      ].join("\n"),
    }),
    [
      credentialPlaceholder,
      origin,
      sampleAsrModel,
      sampleDocModel,
      sampleTextModel,
      sampleTtsModel,
      wsOrigin,
    ],
  );

  const copyText = async (value: string, id: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } catch {
      toast.error("复制失败", "浏览器未授予剪贴板权限，请手动选中复制。");
    }
  };

  const keys = keysQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="API ACCESS & REFERENCE"
        title="API 密钥与接口文档"
        detail="签发以 mp_ 开头的 Bearer 密钥用于脚本或服务端调用；完整 OpenAPI 3.1 规范与在线交互测试可在交互式文档中查看。"
      >
        <a
          href="/docs?lang=zh"
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <BookOpen className="size-3.5" />
          打开交互式 API 文档
          <ExternalLink className="size-3" />
        </a>
        <a
          href="/api/openapi?lang=zh"
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted/50"
        >
          <FileCode2 className="size-3.5" />
          OpenAPI JSON
        </a>
      </PageHeading>

      <Card className="mp-surface-elevated gap-0 py-0">
        <CardHeader className="border-b border-border py-4">
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <KeyRound className="size-4 text-accent" />
              创建新的 API 密钥
            </CardTitle>
            <CardDescription className="text-xs">
              密钥归属于当前账号，通过 Authorization: Bearer mp_...
              访问多模态模型、资产上传与任务接口。
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="py-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createKey.mutate(name);
            }}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <Input
                label="密钥备注名称（可选）"
                placeholder="例如：生产脚本 / 本地 CLI"
                maxLength={64}
                disabled={createKey.isPending}
                value={name}
                onChange={setName}
              />
            </div>
            <Button type="submit" disabled={createKey.isPending} className="sm:shrink-0">
              <Plus className="size-4" />
              {createKey.isPending ? "生成中…" : "生成 API 密钥"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {createdKey && (
        <Card className="gap-0 border-primary/40 bg-primary/5 py-0">
          <CardHeader className="flex flex-row items-start justify-between gap-3 border-b border-primary/20 py-4">
            <div className="space-y-0.5">
              <CardTitle className="text-sm text-foreground">请立即保存新生成的 API 密钥</CardTitle>
              <CardDescription className="text-xs">
                出于安全考虑，系统仅保存密钥哈希，完整明文仅在本次展示。
              </CardDescription>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setCreatedKey(null)}>
              我已保存
            </Button>
          </CardHeader>
          <CardContent className="space-y-4 py-4">
            <div className="flex items-center gap-2">
              <input
                type={showKey ? "text" : "password"}
                readOnly
                aria-label="新生成的 API 密钥"
                value={createdKey.key}
                className="h-10 flex-1 rounded-xl border border-border bg-card px-3 font-mono text-xs text-foreground outline-none"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void copyText(createdKey.key, "new-key")}
              >
                {copiedId === "new-key" ? (
                  <>
                    <Check className="size-3.5 text-emerald-500" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" />
                    复制密钥
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {keysQuery.error && <ErrorNotice error={keysQuery.error} />}

      <Card className="mp-surface-elevated gap-0 overflow-hidden py-0">
        <CardHeader className="flex flex-row items-center justify-between border-b border-border py-3.5">
          <CardTitle className="text-sm">已签发密钥（{keys.length}）</CardTitle>
          <span className="text-[11px] text-muted-foreground">单用户上限 50 枚</span>
        </CardHeader>
        <CardContent className="p-0">
          {keysQuery.isPending ? (
            <Loading />
          ) : !keys.length ? (
            <Empty
              title="还没有 API 密钥"
              detail="点击上方“生成 API 密钥”，即可用命令行、Python 或其它服务调用 ModalPlane 多模态接口。"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3">名称 / 前缀</th>
                    <th className="px-4 py-3">状态</th>
                    <th className="px-4 py-3">创建时间</th>
                    <th className="px-4 py-3">最近使用</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {keys.map((item) => (
                    <tr key={item.id} className="hover:bg-muted/30">
                      <td className="px-4 py-3">
                        <div className="font-medium text-foreground">
                          {item.name || "未命名密钥"}
                        </div>
                        <code className="text-[11px] text-muted-foreground">
                          {item.start ? `${item.start}...` : item.prefix || "mp_"}
                        </code>
                      </td>
                      <td className="px-4 py-3">
                        <AnimatedBadge status={item.enabled ? "success" : "neutral"} size="sm">
                          {item.enabled ? "有效" : "已停用"}
                        </AnimatedBadge>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {formatTime(item.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {item.lastRequest ? formatTime(item.lastRequest) : "尚未使用"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`吊销 ${item.name || item.id}`}
                          onClick={() => setRevokeTarget(item)}
                        >
                          <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="mp-surface-elevated gap-0 py-0">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border py-4">
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Terminal className="size-4 text-accent" />
              多模态 API 快速接入示例
            </CardTitle>
            <CardDescription className="text-xs">
              支持标准 HTTP 调用（详情见 /docs）与 Streamable HTTP MCP 接入（端点：{origin}/mcp）。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 rounded-full px-2.5 text-[11px]"
              onClick={() => void copyText(`${origin}/mcp`, "mcp-endpoint")}
            >
              {copiedId === "mcp-endpoint" ? (
                <>
                  <Check className="size-3 text-emerald-500" />
                  已复制 MCP 地址
                </>
              ) : (
                <>
                  <Copy className="size-3" />
                  复制 MCP 地址
                </>
              )}
            </Button>
            <a
              href="/docs?lang=zh"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              前往 /docs 查看完整接口 <ExternalLink className="size-3" />
            </a>
          </div>
        </CardHeader>
        <CardContent className="py-5">
          <Tabs defaultValue="mcp" variant="pill">
            <TabsList>
              <TabsTrigger value="mcp">MCP 接入</TabsTrigger>
              <TabsTrigger value="streaming">流式语音 (SSE/WS)</TabsTrigger>
              <TabsTrigger value="cli">CLI 命令行</TabsTrigger>
              <TabsTrigger value="models">获取模型列表</TabsTrigger>
              <TabsTrigger value="text">文本推理任务</TabsTrigger>
              <TabsTrigger value="upload">文件上传与解析</TabsTrigger>
              <TabsTrigger value="python">Python 示例</TabsTrigger>
            </TabsList>

            {(["mcp", "streaming", "cli", "models", "text", "upload", "python"] as const).map(
              (tabKey) => (
                <TabsContent key={tabKey} value={tabKey} className="mt-4">
                  <div className="relative rounded-xl border border-border bg-muted/40">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="absolute top-2 right-2 z-10 h-7 px-2.5 text-[11px]"
                      onClick={() => void copyText(snippets[tabKey], `snippet-${tabKey}`)}
                    >
                      {copiedId === `snippet-${tabKey}` ? (
                        <>
                          <Check className="size-3 text-emerald-500" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" />
                          复制代码
                        </>
                      )}
                    </Button>
                    <pre className="overflow-x-auto p-4 pr-24 font-mono text-xs leading-6 text-foreground">
                      <code>{snippets[tabKey]}</code>
                    </pre>
                  </div>
                </TabsContent>
              ),
            )}
          </Tabs>
        </CardContent>
      </Card>

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="吊销并删除此 API 密钥"
        description={`确认删除“${revokeTarget?.name || revokeTarget?.start || ""}”吗？使用该密钥的脚本或服务将立即失去访问权限。`}
        confirmLabel="确认吊销"
        busy={revokeKey.isPending}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => revokeTarget && revokeKey.mutate(revokeTarget.id)}
      />
    </div>
  );
}
