import {
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Boxes,
  Check,
  Copy,
  Database,
  FileText,
  Film,
  Image as ImageIcon,
  KeyRound,
  Lock,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
  Terminal,
  Workflow,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { GitHubMark, MarketingFooter, MarketingNavbar } from "@/components/MarketingChrome.tsx";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { AnimatedNumber } from "@/components/motion/animated-number";
import { BouncyAccordion } from "@/components/motion/bouncy-accordion";
import { Button } from "@/components/motion/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { TextReveal } from "@/components/motion/text-reveal";
import { TextShimmer } from "@/components/motion/text-shimmer";
import { TiltCard } from "@/components/motion/tilt-card";
import { PricingSection } from "@/components/PricingSection.tsx";
import { authClient } from "@/lib/auth.ts";
import { EASE_OUT } from "@/lib/ease";
import { DOCS_ZH_URL, GITHUB_REPO_URL, PRICING_FAQ } from "@/lib/pricing.ts";
import { useToast } from "@/lib/toast.tsx";

type ShowcaseId = "document" | "speech" | "vision" | "mcp";

const SHOWCASES: readonly {
  id: ShowcaseId;
  label: string;
  route: string;
  icon: typeof FileText;
  status: "success" | "loading";
  statusLabel: string;
  flow: string[];
  adapter: string;
  summary: string;
  inputLabel: string;
  inputMeta: string;
  inputBody: string;
  outputTitle: string;
  outputBadge: string;
  outputLines: string[];
  metrics: { label: string; value: string }[];
}[] = [
  {
    id: "document",
    label: "文档解析",
    route: "/workspace?operation=document.parse",
    icon: FileText,
    status: "success",
    statusLabel: "异步完成 · 产物已入库",
    flow: ["PDF / Office", "→", "Markdown + JSON + 内嵌图片"],
    adapter: "mineru.v2",
    summary:
      "MinerU v2 异步提交与 waiting/resume 轮询，自动重写 Markdown 图片地址并保存至私有资产库。",
    inputLabel: "quarterly-report.pdf",
    inputMeta: "18.4 MB · 42 页 · 魔数校验通过",
    inputBody: "启用公式识别、表格结构还原与内嵌图片自动提取，解析完成后保留结构化 JSON。",
    outputTitle: "quarterly-report.md",
    outputBadge: "3 类产物",
    outputLines: [
      "# 2026 Q3 经营分析摘要",
      "已识别表格 12 处、LaTeX 公式 7 处、内嵌图表 9 张",
      "![收入构成图](/api/v1/assets/ast_8f32.../download)",
      "→ 可一键送入「文本生成」继续提炼执行摘要",
    ],
    metrics: [
      { label: "队列机制", value: "pg-boss 延迟恢复" },
      { label: "产物隔离", value: "不可覆盖私有流" },
      { label: "下载支持", value: "HTTP 206 Range" },
    ],
  },
  {
    id: "speech",
    label: "实时流式语音",
    route: "/workspace?operation=audio.synthesize",
    icon: AudioLines,
    status: "loading",
    statusLabel: "双向流式通道就绪",
    flow: ["文本 / 麦克风", "→", "SSE / WS 低延迟语音流"],
    adapter: "cosyvoice.preset · breeze.tts · funasr.stream",
    summary:
      "支持 CosyVoice 3 全模式克隆、Breeze-TTS 2 双分支 CFG 控语气与 FunASR 原生 2pass 实时转写。",
    inputLabel: "实时播报与参考音色",
    inputMeta: "mode=instruct · 16-bit PCM 对齐拼接",
    inputBody:
      "长文本按语速预算自动分句，避免单句截断；支持 `[笑]` 副语言标签与 RMS 能量 VAD 断句。",
    outputTitle: "WS /api/v1/ws/tts & /asr",
    outputBadge: "SSE & WS",
    outputLines: [
      "→ start { deploymentId: 'cosyvoice-3', mode: 'zero_shot' }",
      "← chunk #01 pcm_s16le 24kHz · 118ms 首包延迟",
      "← chunk #02 pcm_s16le 24kHz · 无缝拼接流式播放",
      "→ cancel / flush 实时控制，与配额并发上限联动",
    ],
    metrics: [
      { label: "传输协议", value: "SSE / WebSocket" },
      { label: "鉴权边界", value: "Bearer / Cookie+Origin" },
      { label: "音色控制", value: "Clone / Design / CFG" },
    ],
  },
  {
    id: "vision",
    label: "视觉与生成",
    route: "/workspace?operation=image.generate",
    icon: ImageIcon,
    status: "success",
    statusLabel: "多模态资产可复用",
    flow: ["文本 / 参考图 / 视频", "→", "图库 / 视频产物"],
    adapter: "gemini · openai-compatible · ffmpeg",
    summary: "统一覆盖多图理解、文生图/图生图、FFmpeg 隔离抽帧视频理解与异步视频生成，产物即资产。",
    inputLabel: "视觉分析与生成管线",
    inputMeta: "format_whitelist=mov,matroska · 隔离抽帧",
    inputBody:
      "输入视频在临时沙盒抽样最多 16 帧 JPEG，完成后于 finally 自动清理；生成结果即时进入灯箱画廊。",
    outputTitle: "assets/gallery & video.mp4",
    outputBadge: "一键回流",
    outputLines: [
      "✓ 图像生成：2 张 PNG 已通过魔数校验并写入资产库",
      "✓ 视频理解：已按时间线提取 12 帧关键画面分析",
      "✓ 异步视频生成：remote_handle 持久化，重启不丢失",
      "→ 支持从结果页直接发送到下一跳能力继续处理",
    ],
    metrics: [
      { label: "视频沙盒", value: "受限协议白名单" },
      { label: "原生协议", value: "OpenAI / Claude / Gemini" },
      { label: "防重放", value: "付费超时不自动重试" },
    ],
  },
  {
    id: "mcp",
    label: "MCP & CLI",
    route: "/mcp · /api/openapi",
    icon: Terminal,
    status: "success",
    statusLabel: "12 个 MCP 工具已挂载",
    flow: ["Agent / CLI / SDK", "→", "预签名带外直传"],
    adapter: "Streamable HTTP MCP · OpenAPI 3.1",
    summary:
      "同一枚 mp_ 密钥打通 REST、Scalar 交互文档、Streamable HTTP MCP 与零依赖 Node 22+ CLI。",
    inputLabel: "Authorization: Bearer mp_...",
    inputMeta: "仅限本人配额与私有资产作用域",
    inputBody:
      "通过 create_upload_slot 返回 5 分钟一次性预签名 URL，大文件直接流式 PUT，无需向子工具暴露密钥。",
    outputTitle: "MCP Tool Registry",
    outputBadge: "12 工具 · 2 资源",
    outputLines: [
      "• 账户与目录：get_account_info, list_models",
      "• 带外资产：create_upload_slot, upload_asset, read_asset",
      "• 任务编排：submit_task (waitSeconds), list/get/cancel",
      "• 管理隔离：API 密钥不可访问 /api/v1/admin/*",
    ],
    metrics: [
      { label: "接口规范", value: "OpenAPI 3.1 中英双语" },
      { label: "CLI 依赖", value: "零依赖 Node 22+" },
      { label: "作用域", value: "严格 ownerId 隔离" },
    ],
  },
];

const KEY_METRICS = [
  { value: 15, suffix: "+", label: "原生与兼容多模态适配器" },
  { value: 5, suffix: " 大", label: "统一模态（文/档/图/音/视）" },
  { value: 12, suffix: " 个", label: "Streamable HTTP MCP 工具" },
  { value: 100, suffix: "%", label: "上游凭据服务端加密隔离" },
];

const DEV_SNIPPETS = {
  mcp: `{
  "mcpServers": {
    "modalplane": {
      "url": "https://your-domain.example.com/mcp",
      "headers": {
        "Authorization": "Bearer mp_your_api_key"
      }
    }
  }
}`,
  rest: `curl -sS -X POST "https://your-domain.example.com/api/v1/tasks" \\
  -H "Authorization: Bearer $MODALPLANE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: req_2026_000001" \\
  -d '{
    "operation": "text.generate",
    "deploymentId": "chat-primary",
    "inputs": [{ "slot": "text", "type": "text", "text": "用三句话总结这篇文档的核心结论。" }]
  }'`,
  stream: `# 实时流式语音合成（原始 PCM 二进制流）
curl -sS -X POST "https://your-domain.example.com/api/v1/stream/tts" \\
  -H "Authorization: Bearer $MODALPLANE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "deploymentId": "cosyvoice-tts",
    "text": "欢迎使用 ModalPlane 统一多模态工作台。",
    "format": "binary"
  }' > speech.pcm`,
  docker: `git clone https://github.com/asharca/ModalPlane.git
cd ModalPlane
node scripts/init-env.mjs
docker compose up -d --build
docker compose exec api pnpm user:create`,
};

const SECURITY_PILLARS = [
  {
    icon: Lock,
    title: "AES-256-GCM + AAD 凭据加密",
    detail:
      "上游 API 密钥经由 HKDF(BETTER_AUTH_SECRET) 派生密钥加密并绑定 connectionId AAD 存储；服务端点与密钥永不下发至浏览器。",
  },
  {
    icon: Database,
    title: "原子事务队列与执行围栏",
    detail:
      "任务记录与 pg-boss PostgreSQL 作业同事务写入，具备 executionToken fencing 与 waiting_remote 恢复；付费请求超时不自动重放。",
  },
  {
    icon: ShieldCheck,
    title: "私有流式资产与魔数校验",
    detail:
      "上传文件经 file-type 魔数探测与路径穿越防护落盘；下载支持 HTTP 206 Range 拖拽并强制附带 X-Content-Type-Options: nosniff。",
  },
  {
    icon: KeyRound,
    title: "个人与管理后台双隔离",
    detail:
      "Better Auth 会话与 OIDC SSO 支持；/api/v1/admin/* 仅限管理员 Web 会话访问，Bearer API 密钥与普通账号一律拦截返回 403。",
  },
];

export function Home() {
  const { data: session } = authClient.useSession();
  const isAuthenticated = Boolean(session?.user);
  const toast = useToast();

  const [showcaseId, setShowcaseId] = useState<ShowcaseId>("document");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const activeShowcase = useMemo(
    () => SHOWCASES.find((item) => item.id === showcaseId) ?? SHOWCASES[0],
    [showcaseId],
  );

  const compactFaq = useMemo(
    () =>
      PRICING_FAQ.slice(0, 4).map((item) => ({
        id: item.id,
        title: item.question,
        description: item.answer,
      })),
    [],
  );

  const copySnippet = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
    } catch {
      toast.error("复制失败", "浏览器未授予剪贴板权限，请手动选中复制。");
    }
  };

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <MarketingNavbar />

      <main id="main-content">
        {/* Hero */}
        <section className="mp-hero-mesh relative overflow-hidden pt-16 pb-20 sm:pt-24 sm:pb-24">
          <div aria-hidden="true" className="mp-grid-fade pointer-events-none absolute inset-0" />

          <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-border bg-card/80 px-3.5 py-1.5 text-[11px] font-medium shadow-sm backdrop-blur">
                <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                <TextShimmer duration={3.2} className="font-medium">
                  Apache-2.0 开源 · 统一多模态 AI 基础设施
                </TextShimmer>
                <span className="hidden text-muted-foreground sm:inline">v0.2</span>
              </div>

              <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl lg:text-[3.5rem] lg:leading-[1.12]">
                <TextReveal text="一个工作台，" as="span" split="char" stagger={0.025} />
                <br />
                <span className="mp-text-gradient">驾驭全部多模态 AI 能力</span>
              </h1>

              <p className="mx-auto mt-6 max-w-2xl text-sm leading-7 text-muted-foreground sm:text-base sm:leading-8">
                将文本、文档解析、图像、实时流式语音与视频统一接入可追踪的 PostgreSQL + pg-boss
                任务队列。凭据服务端加密隔离、产物一键复用流转，原生提供 OpenAPI 3.1 与 MCP 协议。
              </p>

              <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
                <Link
                  to={isAuthenticated ? "/workspace" : "/login"}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground shadow-[0_10px_28px_-10px_var(--primary)] transition-transform hover:-translate-y-0.5 hover:bg-primary/90"
                >
                  <Sparkles className="size-4" />
                  {isAuthenticated ? "进入工作台" : "立即开始体验"}
                  <ArrowRight className="size-4" />
                </Link>
                <Link
                  to="/pricing"
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-full border border-border bg-card/85 px-6 text-sm font-medium text-foreground backdrop-blur transition-colors hover:border-border-strong hover:bg-muted/70"
                >
                  查看定价方案
                </Link>
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-border bg-card/60 px-5 text-sm font-medium text-muted-foreground backdrop-blur transition-colors hover:border-border-strong hover:text-foreground"
                >
                  <GitHubMark className="size-4" />
                  GitHub
                  <ArrowUpRight className="size-3.5" />
                </a>
              </div>

              <div className="mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Check className="size-3.5 text-emerald-500" />
                  Apache-2.0 可商用自托管
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="size-3.5 text-emerald-500" />
                  BYOK 模型费用零加价
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="size-3.5 text-emerald-500" />
                  无需 Redis · Docker 一键启动
                </span>
              </div>
            </div>

            {/* Interactive Workbench Preview */}
            <div className="mx-auto mt-14 max-w-5xl">
              <div className="mb-4 flex justify-center">
                <Tabs
                  value={showcaseId}
                  onValueChange={(value) => setShowcaseId(value as ShowcaseId)}
                  variant="pill"
                >
                  <TabsList
                    aria-label="切换产品场景预览"
                    className="flex-wrap justify-center border border-border bg-card/80 p-1 backdrop-blur"
                  >
                    {SHOWCASES.map((item) => {
                      const Icon = item.icon;
                      return (
                        <TabsTrigger
                          key={item.id}
                          value={item.id}
                          icon={<Icon className="size-3.5" />}
                          className="px-3.5 text-xs"
                        >
                          {item.label}
                        </TabsTrigger>
                      );
                    })}
                  </TabsList>
                </Tabs>
              </div>

              <TiltCard
                max={4}
                glare
                className="mp-surface-elevated rounded-3xl border border-border-strong/70"
              >
                <div className="overflow-hidden rounded-3xl bg-card/95 backdrop-blur-xl">
                  {/* Mock Browser Chrome */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/45 px-4 py-3 sm:px-5">
                    <div className="flex items-center gap-2">
                      <span className="size-2.5 rounded-full bg-rose-500/75" aria-hidden="true" />
                      <span className="size-2.5 rounded-full bg-amber-500/75" aria-hidden="true" />
                      <span
                        className="size-2.5 rounded-full bg-emerald-500/75"
                        aria-hidden="true"
                      />
                      <span className="ml-2 hidden rounded-md border border-border bg-background/80 px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
                        modalplane.app{activeShowcase.route}
                      </span>
                    </div>
                    <AnimatedBadge
                      status={activeShowcase.status}
                      size="sm"
                      pulse={activeShowcase.status === "loading"}
                      contentKey={activeShowcase.id}
                    >
                      {activeShowcase.statusLabel}
                    </AnimatedBadge>
                  </div>

                  {/* Preview Body */}
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={activeShowcase.id}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.25, ease: EASE_OUT }}
                      className="grid gap-5 p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
                    >
                      <div className="flex flex-col justify-between gap-5">
                        <div className="space-y-3">
                          <div className="inline-flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span className="rounded bg-muted px-2 py-0.5 font-medium text-foreground/85">
                              {activeShowcase.flow[0]}
                            </span>
                            <span className="text-muted-foreground">{activeShowcase.flow[1]}</span>
                            <span className="rounded bg-accent/12 px-2 py-0.5 font-medium text-accent">
                              {activeShowcase.flow[2]}
                            </span>
                          </div>
                          <h2 className="text-lg font-semibold text-foreground sm:text-xl">
                            {activeShowcase.label}
                          </h2>
                          <p className="text-xs leading-6 text-muted-foreground">
                            {activeShowcase.summary}
                          </p>
                        </div>

                        <div className="rounded-2xl border border-border bg-background/80 p-4">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-foreground">
                              {activeShowcase.inputLabel}
                            </span>
                            <span className="font-mono text-[10px] text-accent">
                              {activeShowcase.adapter}
                            </span>
                          </div>
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            {activeShowcase.inputMeta}
                          </p>
                          <p className="mt-2.5 border-t border-border/70 pt-2.5 text-[11px] leading-5 text-foreground/85">
                            {activeShowcase.inputBody}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-border bg-muted/35 p-4 sm:p-5">
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-medium text-foreground">
                              {activeShowcase.outputTitle}
                            </span>
                            <span className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
                              {activeShowcase.outputBadge}
                            </span>
                          </div>
                          <div className="space-y-2 rounded-xl border border-border bg-background/90 p-3.5 font-mono text-[11px] leading-6 text-foreground/90">
                            {activeShowcase.outputLines.map((line) => (
                              <div key={line} className="break-words">
                                {line}
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          {activeShowcase.metrics.map((metric) => (
                            <div
                              key={metric.label}
                              className="rounded-xl border border-border/80 bg-card/90 px-3 py-2.5"
                            >
                              <div className="text-[10px] text-muted-foreground">
                                {metric.label}
                              </div>
                              <div className="mt-0.5 truncate text-[11px] font-semibold text-foreground">
                                {metric.value}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </TiltCard>
            </div>
          </div>
        </section>

        {/* Metrics Strip */}
        <section className="border-y border-border bg-muted/25">
          <div className="mx-auto grid max-w-7xl grid-cols-2 gap-6 px-4 py-10 sm:px-6 lg:grid-cols-4 lg:px-8">
            {KEY_METRICS.map((item) => (
              <div key={item.label} className="text-center">
                <div className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
                  <AnimatedNumber value={item.value} duration={1.1} />
                  <span className="text-accent">{item.suffix}</span>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">{item.label}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Bento Capabilities */}
        <section id="capabilities" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
              Capabilities
            </div>
            <h2 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
              为生产级多模态工作流而设计
            </h2>
            <p className="mt-3 text-sm leading-7 text-muted-foreground">
              告别零散的测试脚本与硬编码品牌分支，以统一协议、隔离队列与私有资产库串联从理解到生成的每一步。
            </p>
          </div>

          <div className="mt-12 grid gap-4 md:grid-cols-12">
            {/* Tile 1 - wide */}
            <article className="mp-surface-elevated flex flex-col justify-between gap-6 rounded-3xl border p-6 sm:p-8 md:col-span-7">
              <div className="space-y-3">
                <span className="grid size-10 place-items-center rounded-xl border border-accent/25 bg-accent/10 text-accent">
                  <Boxes className="size-5" />
                </span>
                <h3 className="text-xl font-semibold text-foreground">
                  能力即数据 · 零品牌硬编码分支
                </h3>
                <p className="text-xs leading-6 text-muted-foreground sm:text-sm">
                  每个适配器通过 Zod Schema
                  声明输入槽位、输出产物类型、参数约束与取消/重放策略。工作台、目录与校验引擎自动驱动，新增模型无需改写前端页面。
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {[
                  { icon: MessageSquareText, label: "OpenAI / Claude / Gemini" },
                  { icon: FileText, label: "MinerU v2" },
                  { icon: AudioLines, label: "CosyVoice 3 · Breeze-TTS 2" },
                  { icon: Film, label: "FunASR · FFmpeg" },
                ].map((chip) => (
                  <span
                    key={chip.label}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-3 py-1.5 text-[11px] font-medium text-foreground/90"
                  >
                    <chip.icon className="size-3.5 text-accent" />
                    {chip.label}
                  </span>
                ))}
              </div>
            </article>

            {/* Tile 2 - narrow */}
            <article className="mp-surface-elevated flex flex-col justify-between gap-6 rounded-3xl border p-6 sm:p-8 md:col-span-5">
              <div className="space-y-3">
                <span className="grid size-10 place-items-center rounded-xl border border-border bg-muted/60 text-accent">
                  <AudioLines className="size-5" />
                </span>
                <h3 className="text-xl font-semibold text-foreground">实时流式语音 & 异步恢复</h3>
                <p className="text-xs leading-6 text-muted-foreground sm:text-sm">
                  同时涵盖低延迟 SSE / WebSocket 双向语音流与 MinerU、视频生成等长耗时远端作业的
                  waiting / resume 延迟轮询恢复。
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                <div className="rounded-xl border border-border bg-muted/40 p-3">
                  <div className="font-semibold text-foreground">WS / SSE</div>
                  <div className="mt-0.5 text-muted-foreground">RMS VAD & 2pass</div>
                </div>
                <div className="rounded-xl border border-border bg-muted/40 p-3">
                  <div className="font-semibold text-foreground">OAuth 2.1</div>
                  <div className="mt-0.5 text-muted-foreground">PKCE 一键导入网关</div>
                </div>
              </div>
            </article>

            {/* Tile 3 - narrow */}
            <article className="mp-surface-elevated flex flex-col justify-between gap-6 rounded-3xl border p-6 sm:p-8 md:col-span-5">
              <div className="space-y-3">
                <span className="grid size-10 place-items-center rounded-xl border border-border bg-muted/60 text-accent">
                  <ShieldCheck className="size-5" />
                </span>
                <h3 className="text-xl font-semibold text-foreground">独立管理后台与三级配额</h3>
                <p className="text-xs leading-6 text-muted-foreground sm:text-sm">
                  个人工作区与 /admin/*
                  控制台物理分离。支持单用户覆盖、全局默认与环境变量三级配额（含无限配额），并防止自降级或降级最后一位管理员。
                </p>
              </div>
              <div className="rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 font-mono text-[11px] text-muted-foreground">
                user_quotas &gt; quota_defaults &gt; env.MAX_*
              </div>
            </article>

            {/* Tile 4 - wide */}
            <article className="mp-surface-elevated flex flex-col justify-between gap-6 rounded-3xl border p-6 sm:p-8 md:col-span-7">
              <div className="space-y-3">
                <span className="grid size-10 place-items-center rounded-xl border border-accent/25 bg-accent/10 text-accent">
                  <Workflow className="size-5" />
                </span>
                <h3 className="text-xl font-semibold text-foreground">私有资产库与产物一键回流</h3>
                <p className="text-xs leading-6 text-muted-foreground sm:text-sm">
                  每次任务输出均以不可覆盖的私有资产保存，支持图片灯箱、Markdown 安全渲染与 HTTP 206
                  Range 音视频自由拖拽。任何文本、图片或音频产物都能一键送回工作台进入下一跳模型。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded-lg border border-border bg-background px-3 py-1.5 font-medium text-foreground">
                  PDF 文档解析
                </span>
                <ArrowRight className="size-3.5 text-accent" />
                <span className="rounded-lg border border-border bg-background px-3 py-1.5 font-medium text-foreground">
                  文本摘要提炼
                </span>
                <ArrowRight className="size-3.5 text-accent" />
                <span className="rounded-lg border border-border bg-background px-3 py-1.5 font-medium text-foreground">
                  CosyVoice 3 播报音频
                </span>
              </div>
            </article>
          </div>
        </section>

        {/* Developer Experience */}
        <section id="developers" className="border-y border-border bg-muted/25 py-20">
          <div className="mx-auto grid max-w-7xl gap-10 px-4 sm:px-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-center lg:px-8">
            <div className="space-y-5">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
                Developer First
              </div>
              <h2 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
                一次接入，同时打通网页、API、CLI 与 MCP
              </h2>
              <p className="text-sm leading-7 text-muted-foreground">
                在工作台签发以 <code>mp_</code> 开头的 Bearer 密钥即可调用完整 REST v1 接口与
                Streamable HTTP MCP 服务端。内置中英双语 OpenAPI 3.1 规范与 Scalar 在线调试文档。
              </p>

              <ul className="space-y-2.5 text-xs text-foreground/90">
                <li className="flex items-center gap-2">
                  <Check className="size-4 text-accent" />
                  12 个 MCP 工具与 2 个只读资源，适配主流 AI 编程客户端
                </li>
                <li className="flex items-center gap-2">
                  <Check className="size-4 text-accent" />
                  预签名直传 URL，大文件无需经由 MCP JSON 载荷中转
                </li>
                <li className="flex items-center gap-2">
                  <Check className="size-4 text-accent" />
                  零依赖 Node 22+ CLI（<code>packages/cli/modalplane.mjs</code>）
                </li>
              </ul>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <a
                  href={DOCS_ZH_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <BookOpen className="size-3.5" />
                  打开 Scalar API 文档
                  <ArrowUpRight className="size-3.5" />
                </a>
                <Link
                  to={isAuthenticated ? "/keys" : "/login"}
                  className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border bg-card px-5 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted/60"
                >
                  {isAuthenticated ? "管理 API 密钥" : "登录后获取密钥"}
                </Link>
              </div>
            </div>

            <div className="mp-surface-elevated overflow-hidden rounded-3xl border">
              <div className="p-4 sm:p-5">
                <Tabs defaultValue="mcp" variant="pill">
                  <TabsList className="flex-wrap">
                    <TabsTrigger value="mcp" className="text-xs">
                      MCP 配置
                    </TabsTrigger>
                    <TabsTrigger value="rest" className="text-xs">
                      REST API
                    </TabsTrigger>
                    <TabsTrigger value="stream" className="text-xs">
                      流式语音
                    </TabsTrigger>
                    <TabsTrigger value="docker" className="text-xs">
                      Docker 部署
                    </TabsTrigger>
                  </TabsList>

                  {(["mcp", "rest", "stream", "docker"] as const).map((tabKey) => (
                    <TabsContent key={tabKey} value={tabKey} className="mt-4">
                      <div className="relative overflow-hidden rounded-2xl border border-border bg-background/90">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="absolute top-2.5 right-2.5 z-10 h-7 px-2.5 text-[11px]"
                          onClick={() => void copySnippet(DEV_SNIPPETS[tabKey], tabKey)}
                        >
                          {copiedKey === tabKey ? (
                            <>
                              <Check className="size-3 text-emerald-500" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="size-3" />
                              复制
                            </>
                          )}
                        </Button>
                        <pre className="overflow-x-auto p-4 pr-20 font-mono text-[11px] leading-6 text-foreground">
                          <code>{DEV_SNIPPETS[tabKey]}</code>
                        </pre>
                      </div>
                    </TabsContent>
                  ))}
                </Tabs>
              </div>
            </div>
          </div>
        </section>

        {/* Security Architecture */}
        <section id="architecture" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
              Security & Reliability
            </div>
            <h2 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
              企业级安全边界，默认内建而非事后补丁
            </h2>
            <p className="mt-3 text-sm leading-7 text-muted-foreground">
              针对多租户数据隔离、付费上游防重放与模型输出不可信风险，从存储到队列建立端到端约束。
            </p>
          </div>

          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {SECURITY_PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <article
                  key={pillar.title}
                  className="mp-surface-elevated flex flex-col gap-3 rounded-2xl border p-5"
                >
                  <span className="grid size-9 place-items-center rounded-xl border border-accent/25 bg-accent/10 text-accent">
                    <Icon className="size-4" />
                  </span>
                  <h3 className="text-sm font-semibold text-foreground">{pillar.title}</h3>
                  <p className="text-xs leading-6 text-muted-foreground">{pillar.detail}</p>
                </article>
              );
            })}
          </div>
        </section>

        {/* Compact Open-Core Pricing */}
        <section id="pricing" className="border-t border-border bg-muted/20 py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto mb-10 max-w-2xl text-center">
              <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
                Open-Core Pricing
              </div>
              <h2 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
                透明定价，从开源自托管平滑演进至企业私有化
              </h2>
              <p className="mt-3 text-sm leading-7 text-muted-foreground">
                社区版以 Apache-2.0 协议永久免费商用；需要托管高可用或专属 SLA 时随时无缝升级。
              </p>
            </div>

            <PricingSection mode="compact" isAuthenticated={isAuthenticated} />

            <div className="mt-10 text-center">
              <Link
                to="/pricing"
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border bg-card px-5 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted/60"
              >
                查看完整功能对比矩阵、席位估算器与 FAQ
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
          </div>
        </section>

        {/* Selected FAQ */}
        <section className="mx-auto max-w-3xl px-4 py-20 sm:px-6">
          <div className="mb-8 text-center">
            <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              常见问题
            </h2>
          </div>
          <BouncyAccordion items={compactFaq} defaultValue={compactFaq[0]?.id} collapsible />
        </section>

        {/* Final Obsidian CTA */}
        <section className="mx-auto max-w-7xl px-4 pb-24 sm:px-6 lg:px-8">
          <div className="mp-hero-mesh relative overflow-hidden rounded-[2rem] border border-border-strong bg-card px-6 py-14 text-center sm:px-12 sm:py-16">
            <div aria-hidden="true" className="mp-grid-fade pointer-events-none absolute inset-0" />
            <div className="relative mx-auto max-w-2xl space-y-5">
              <h2 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
                立即部署属于你的多模态 AI 控制面
              </h2>
              <p className="text-sm leading-7 text-muted-foreground">
                无需复杂中间件，三条命令即可用 Docker 启动完整工作台；或查阅定价与企业交付方案。
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <Link
                  to={isAuthenticated ? "/workspace" : "/login"}
                  className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90"
                >
                  {isAuthenticated ? "进入工作台" : "免费开始使用"}
                  <ArrowRight className="size-4" />
                </Link>
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-background/80 px-6 text-sm font-medium text-foreground backdrop-blur transition-colors hover:border-border-strong"
                >
                  <GitHubMark className="size-4" />
                  浏览 GitHub 源码
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  );
}
