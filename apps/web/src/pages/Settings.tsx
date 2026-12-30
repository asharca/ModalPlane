import { Blocks, Database, ShieldCheck, Terminal, Workflow } from "lucide-react";
import { PageHeading, RouterButtonLink } from "@/components/common.tsx";
import { Alert, AlertContent, AlertDescription, AlertIcon } from "@/components/motion/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/motion/card";
import { formatBytes, formatQuotaBytes, formatQuotaCount } from "@/lib/api.ts";
import { useUser } from "@/lib/user.ts";

export function Settings() {
  const user = useUser();

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="OPERATOR GUIDE & QUOTAS"
        title="部署配置与账户配额"
        detail="支持数据库在线管理模型连接与部署（AES-256-GCM 加密凭据），也兼容服务端只读配置文件 config/models.local.json。"
      >
        {user.role === "admin" && (
          <RouterButtonLink to="/admin/models">打开管理员模型配置</RouterButtonLink>
        )}
      </PageHeading>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">当前账户</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className="text-sm font-semibold text-foreground">{user.name}</div>
            <div className="text-xs text-muted-foreground">
              {user.role === "admin" ? "管理员" : "普通成员"} · {user.email}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">活跃任务配额</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-lg font-semibold tabular-nums text-foreground">
              {user.quotas.activeTasks} / {formatQuotaCount(user.quotas.maxActiveTasks)}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">资产数量配额</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-lg font-semibold tabular-nums text-foreground">
              {user.quotas.assetCount} / {formatQuotaCount(user.quotas.maxAssets)}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">存储空间配额</CardTitle>
          </CardHeader>
          <CardContent className="space-y-0.5">
            <div className="text-lg font-semibold tabular-nums text-foreground">
              {formatBytes(user.quotas.storageBytes)} /{" "}
              {formatQuotaBytes(user.quotas.maxStorageBytes)}
            </div>
            <div className="text-[11px] text-muted-foreground tabular-nums">
              单文件上限 {formatQuotaBytes(user.quotas.maxUploadBytes)}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="gap-4 py-5">
          <CardHeader className="flex flex-row items-center gap-2.5 pb-0">
            <Database className="size-5 text-accent" />
            <CardTitle className="text-sm">方式一：管理员在线管理（推荐）</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs leading-6 text-muted-foreground">
            <p>
              管理员账号可直接进入 <code>模型配置管理</code> 页面新增上游 API
              连接与多模态部署，保存后即时生效，无需重启服务。
            </p>
            <p>使用 CLI 提升管理员权限：</p>
            <pre className="overflow-x-auto rounded-xl border border-border bg-muted/50 p-3 font-mono text-[11px] text-foreground">
              pnpm user:promote user@example.com
            </pre>
          </CardContent>
        </Card>

        <Card className="gap-4 py-5">
          <CardHeader className="flex flex-row items-center gap-2.5 pb-0">
            <Terminal className="size-5 text-accent" />
            <CardTitle className="text-sm">方式二：静态配置 config/models.local.json</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs leading-6 text-muted-foreground">
            <p>
              对于不希望在线改动的固定部署，可在服务端编辑 <code>config/models.local.json</code>{" "}
              并重启 API 与 Worker：
            </p>
            <pre className="overflow-x-auto rounded-xl border border-border bg-muted/50 p-3 font-mono text-[11px] text-foreground">{`{
  "id": "local-mineru",
  "name": "MinerU 文档解析",
  "adapter": "mineru.v2",
  "model": "hybrid-engine",
  "revision": "3.4.4",
  "locality": "local",
  "enabled": true,
  "baseUrl": "http://127.0.0.1:8001",
  "apiKeyEnv": "MINERU_API_KEY"
}`}</pre>
          </CardContent>
        </Card>

        <Card className="gap-4 py-5">
          <CardHeader className="flex flex-row items-center gap-2.5 pb-0">
            <Blocks className="size-5 text-accent" />
            <CardTitle className="text-sm">支持的统一多模态适配器</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs leading-6 text-muted-foreground">
            <p>
              <code>openai-compatible.chat</code>（文本生成）、<code>anthropic.messages</code>
              （Claude 对话）、<code>gemini.generate</code>（Gemini 对话）、<code>mineru.v2</code>
              （PDF/Office/图片文档解析，异步轮询与提取图片入库）、
              <code>openai-compatible.vision</code> / <code>anthropic.vision</code> /{" "}
              <code>gemini.vision</code>（图像理解）、
              <code>openai-compatible.image-generate</code> / <code>gemini.image-generate</code>
              （文生图/图生图）、
              <code>openai-compatible.transcription</code> / <code>funasr.batch</code> /{" "}
              <code>funasr.stream</code>（语音转写与原生流式）、
              <code>openai-compatible.audio-chat</code> / <code>gemini.audio</code>（音频理解）、
              <code>openai-compatible.speech</code> / <code>cosyvoice.preset</code>（CosyVoice 3
              全模式）/ <code>breeze.tts</code>（Breeze-TTS 2 全参数语音合成）、
              <code>openai-compatible.video-frames</code> / <code>gemini.video</code>（视频理解）、
              <code>openai-compatible.video-generate</code>（异步视频生成）。
            </p>
          </CardContent>
        </Card>

        <Card className="gap-4 py-5">
          <CardHeader className="flex flex-row items-center gap-2.5 pb-0">
            <Workflow className="size-5 text-accent" />
            <CardTitle className="text-sm">执行队列与安全边界</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs leading-6 text-muted-foreground">
            <p>
              任务行与 <code>pg-boss</code> PostgreSQL 作业在同一事务内原子写入；Worker
              具备执行令牌隔离、远端异步 <code>waiting/resume</code> 恢复、以及超时上传资产回收。
            </p>
            <Alert variant="info">
              <AlertIcon>
                <ShieldCheck className="size-4" />
              </AlertIcon>
              <AlertContent>
                <AlertDescription>
                  外部服务强制使用 HTTPS；不可重放的付费请求在超时或中断后不会自动重复提交。
                </AlertDescription>
              </AlertContent>
            </Alert>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
