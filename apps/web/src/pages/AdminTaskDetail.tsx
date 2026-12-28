import { isTerminal } from "@modalplane/core/policy";
import type { AdminTaskSnapshot, ResultOutput } from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  ListChecks,
  Shield,
  Trash2,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import Markdown from "react-markdown";
import { Link, useNavigate, useParams } from "react-router-dom";
import remarkGfm from "remark-gfm";
import { ImageGeneration } from "@/components/agents/image-generation";
import {
  ConfirmModal,
  Empty,
  ErrorNotice,
  Loading,
  ModalityFlowBadge,
  PageHeading,
  phaseLabel,
  RouterButtonLink,
  Status,
} from "@/components/common.tsx";
import { AIThinkingLoader } from "@/components/motion/ai-thinking-patterns";
import { Alert, AlertContent, AlertDescription, AlertIcon } from "@/components/motion/alert";
import { Button } from "@/components/motion/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/motion/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleIndicator,
  CollapsibleTrigger,
} from "@/components/motion/collapsible";
import {
  ImageViewer,
  ImageViewerCaption,
  ImageViewerClose,
  ImageViewerContent,
  ImageViewerCounter,
  ImageViewerNext,
  ImageViewerPrevious,
  ImageViewerThumbnail,
  type LightboxImage,
} from "@/components/motion/morphing-lightbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { errorCodeMessage, formatBytes, formatTime, message, request } from "@/lib/api.ts";
import { operationMeta } from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";

const adminAssetUrl = (assetId: string) => `/api/v1/admin/assets/${assetId}/download`;

function CopyTextButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("复制失败", "浏览器未授予剪贴板权限。");
    }
  };
  return (
    <Button type="button" variant="secondary" size="sm" onClick={() => void copy()}>
      {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
      {copied ? "已复制" : "复制"}
    </Button>
  );
}

function AdminOutputBlock({ output }: { output: ResultOutput }) {
  const inlineUrl = adminAssetUrl(output.assetId);
  const downloadUrl = `${inlineUrl}?download=1`;

  return (
    <Card variant="outlined" size="compact" className="gap-0 overflow-hidden py-0">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border py-3.5">
        <div className="min-w-0">
          <CardTitle className="truncate text-xs">{output.filename}</CardTitle>
          <p className="text-[10px] text-muted-foreground">{output.mimeType}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {output.preview && <CopyTextButton text={output.preview} />}
          <a
            href={downloadUrl}
            download
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
          >
            <Download className="size-3.5" />
            下载
          </a>
        </div>
      </CardHeader>

      <CardContent className="py-4">
        {output.kind === "audio" && (
          <audio
            controls
            src={inlineUrl}
            preload="metadata"
            className="w-full"
            aria-label={output.filename}
          >
            <track kind="captions" />
          </audio>
        )}

        {output.kind === "video" && (
          <video
            controls
            src={inlineUrl}
            preload="metadata"
            className="aspect-video w-full rounded-xl bg-black object-contain"
            aria-label={output.filename}
          >
            <track kind="captions" />
          </video>
        )}

        {output.kind === "document" && (
          <Tabs defaultValue="rendered" variant="underline">
            <TabsList className="mb-3">
              <TabsTrigger value="rendered">
                <FileText className="size-3.5" />
                排版视图
              </TabsTrigger>
              <TabsTrigger value="source">
                <FileCode2 className="size-3.5" />
                Markdown 源码
              </TabsTrigger>
            </TabsList>
            <TabsContent value="rendered">
              <div className="mp-prose max-h-[640px] overflow-y-auto pr-1">
                <Markdown remarkPlugins={[remarkGfm]}>
                  {output.preview ?? "请下载文件查看完整内容。"}
                </Markdown>
              </div>
            </TabsContent>
            <TabsContent value="source">
              <pre className="max-h-[640px] overflow-auto rounded-xl border border-border bg-muted/40 p-4 font-mono text-xs leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {output.preview ?? "请下载文件查看完整内容。"}
              </pre>
            </TabsContent>
          </Tabs>
        )}

        {(output.kind === "text" || output.kind === "json") && (
          <pre className="max-h-[640px] overflow-auto rounded-xl border border-border bg-muted/40 p-4 font-mono text-xs leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {output.preview ?? "请下载文件查看完整内容。"}
          </pre>
        )}

        {output.preview && output.preview.length >= 32_000 && (
          <p className="mt-3 text-[11px] text-muted-foreground">
            预览最多展示前 32,000 个字符，完整内容请点击右上角下载。
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export function AdminTaskDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const query = useQuery({
    queryKey: ["admin", "task", id],
    queryFn: ({ signal }) => request<AdminTaskSnapshot>(`/api/v1/admin/tasks/${id}`, { signal }),
    refetchInterval: (q) => (q.state.data && isTerminal(q.state.data.status) ? false : 2000),
  });

  const events = useQuery({
    queryKey: ["admin", "task-events", id, query.data?.status],
    queryFn: () =>
      request<{ items: { id: string; message: string; createdAt: string }[] }>(
        `/api/v1/admin/tasks/${id}/events`,
      ),
    refetchInterval: query.data && isTerminal(query.data.status) ? false : 3000,
  });

  const cancel = useMutation({
    mutationFn: () =>
      request<AdminTaskSnapshot>(`/api/v1/admin/tasks/${id}/cancel`, { method: "POST" }),
    onSuccess: async () => {
      toast.info("已提交代取消请求");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "task", id] }),
        client.invalidateQueries({ queryKey: ["admin", "tasks"] }),
        client.invalidateQueries({ queryKey: ["admin", "overview"] }),
      ]);
    },
    onError: (err) => toast.error("取消失败", message(err)),
  });

  const remove = useMutation({
    mutationFn: () => request(`/api/v1/admin/tasks/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      toast.success("任务记录已删除");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "tasks"] }),
        client.invalidateQueries({ queryKey: ["admin", "overview"] }),
        client.invalidateQueries({ queryKey: ["admin", "users"] }),
      ]);
      navigate("/admin/tasks", { replace: true });
    },
    onError: (err) => toast.error("删除失败", message(err)),
  });

  if (query.isPending) return <Loading />;
  if (query.error || !query.data) return <ErrorNotice error={query.error} />;

  const task = query.data;
  const meta = operationMeta(task.operation);
  const terminal = isTerminal(task.status);
  const outputs = task.result?.outputs ?? [];
  const imageOutputs = outputs.filter((o) => o.kind === "image");
  const otherOutputs = outputs.filter((o) => o.kind !== "image");
  const lightboxImages: LightboxImage[] = imageOutputs.map((img) => ({
    id: img.assetId,
    src: adminAssetUrl(img.assetId),
    alt: img.filename,
    width: 1024,
    height: 1024,
    caption: img.filename,
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/admin/tasks"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          返回全站任务
        </Link>
        <div className="flex items-center gap-2">
          {!terminal && (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={
                cancel.isPending ||
                task.status === "cancel_requested" ||
                (task.status === "running" && !task.supportsCancel)
              }
              onClick={() => cancel.mutate()}
            >
              <XCircle className="size-3.5" />
              代为取消
            </Button>
          )}
          {terminal && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="size-3.5" />
              删除记录
            </Button>
          )}
        </div>
      </div>

      <PageHeading
        eyebrow="ADMIN · TASK INSPECTION"
        title={task.title || meta.label}
        detail={`${meta.label} · ${task.id}`}
      >
        <div className="flex items-center gap-2">
          <ModalityFlowBadge inputs={meta.inputModalities} outputs={meta.outputModalities} />
          <Status value={task.status} phase={task.phase} />
        </div>
      </PageHeading>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {task.result ? (
            <>
              {task.result.warnings.map((warning) => (
                <Alert key={warning} variant="warning">
                  <AlertIcon />
                  <AlertContent>
                    <AlertDescription>{warning}</AlertDescription>
                  </AlertContent>
                </Alert>
              ))}

              {imageOutputs.length > 0 && (
                <Card className="gap-0 py-0">
                  <CardHeader className="flex flex-row items-center justify-between border-b border-border py-4">
                    <CardTitle className="text-sm">图像产物（{imageOutputs.length}）</CardTitle>
                    <span className="text-[11px] text-muted-foreground">点击图片放大查看</span>
                  </CardHeader>
                  <CardContent className="py-4">
                    <ImageViewer images={lightboxImages} label="任务生成图片画廊">
                      <div className="grid gap-3 sm:grid-cols-2">
                        {lightboxImages.map((img) => (
                          <div
                            key={img.id}
                            className="space-y-2 rounded-xl border border-border bg-muted/20 p-2.5"
                          >
                            <ImageViewerThumbnail
                              imageId={img.id}
                              className="aspect-square w-full overflow-hidden rounded-lg"
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                              <span className="truncate text-[11px] text-muted-foreground">
                                {img.caption}
                              </span>
                              <a
                                href={`${img.src}?download=1`}
                                download
                                className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[11px] hover:bg-muted"
                              >
                                <Download className="size-3" />
                                下载
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                      <ImageViewerContent>
                        <ImageViewerClose />
                        <ImageViewerPrevious />
                        <ImageViewerCounter />
                        <ImageViewerCaption />
                        <ImageViewerNext />
                      </ImageViewerContent>
                    </ImageViewer>
                  </CardContent>
                </Card>
              )}

              {otherOutputs.map((output) => (
                <AdminOutputBlock key={output.assetId} output={output} />
              ))}
            </>
          ) : task.status === "failed" ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
                <span className="grid size-12 place-items-center rounded-2xl bg-destructive/10 text-destructive">
                  <AlertCircle className="size-6" />
                </span>
                <h3 className="text-base font-semibold text-foreground">任务未能完成</h3>
                {task.errorCode && (
                  <code className="rounded-md bg-muted px-2 py-0.5 text-xs text-destructive">
                    {task.errorCode}
                  </code>
                )}
                {task.errorCode && errorCodeMessage(task.errorCode) && (
                  <p className="max-w-md text-xs leading-6 text-muted-foreground">
                    {errorCodeMessage(task.errorCode)}
                  </p>
                )}
                <RouterButtonLink to="/admin/tasks" className="mt-2">
                  返回全站任务
                </RouterButtonLink>
              </CardContent>
            </Card>
          ) : task.status === "canceled" ? (
            <Card>
              <CardContent>
                <Empty
                  title="任务已取消"
                  detail="本次执行已终止，没有保存最终输出。"
                  action
                  actionLabel="返回全站任务"
                  actionTo="/admin/tasks"
                />
              </CardContent>
            </Card>
          ) : task.operation === "image.generate" ? (
            <Card>
              <CardContent>
                <ImageGeneration
                  status={task.status === "queued" ? "queued" : "generating"}
                  prompt={task.title}
                  statusText={phaseLabel(task.phase)}
                  aspectRatio="16 / 9"
                />
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
                <AIThinkingLoader
                  pattern="connected-nodes"
                  state="thinking"
                  size={40}
                  labels={{ thinking: phaseLabel(task.phase), complete: "完成", stopped: "已停止" }}
                />
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    {task.status === "queued"
                      ? "任务正在排队等待 Worker 领取"
                      : task.status === "cancel_requested"
                        ? "正在请求停止执行"
                        : task.phase === "waiting_remote"
                          ? "远端模型正在异步处理，Worker 将持续轮询结果"
                          : "正在处理多模态内容"}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    当前阶段：<code>{phaseLabel(task.phase)}</code> · 页面自动刷新进度
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {task.inputs && task.inputs.length > 0 && (
            <Card variant="muted" size="compact" className="gap-0 py-2">
              <CardContent>
                <Collapsible defaultOpen={false}>
                  <CollapsibleTrigger className="flex w-full items-center justify-between text-xs font-medium text-foreground">
                    <span>输入内容与关联参数（{task.inputs.length} 项）</span>
                    <CollapsibleIndicator />
                  </CollapsibleTrigger>
                  <CollapsibleContent contentClassName="mt-3 space-y-3 border-t border-border pt-3">
                    {task.inputs.map((inp) => (
                      <div
                        key={`${inp.slot}-${inp.type === "asset" ? inp.assetId : inp.text.slice(0, 24)}`}
                        className="rounded-lg border border-border bg-card/60 p-3 text-xs"
                      >
                        <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>槽位：{inp.slot}</span>
                          <span>{inp.type === "text" ? "文本" : (inp.mimeType ?? "文件资产")}</span>
                        </div>
                        {inp.type === "text" ? (
                          <p className="whitespace-pre-wrap text-foreground/90 [overflow-wrap:anywhere]">
                            {inp.text}
                          </p>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium">
                              {inp.filename ?? inp.assetId}
                            </span>
                            <div className="flex shrink-0 items-center gap-2">
                              {inp.byteSize !== undefined && (
                                <span className="text-[11px] text-muted-foreground">
                                  {formatBytes(inp.byteSize)}
                                </span>
                              )}
                              <a
                                href={`${adminAssetUrl(inp.assetId)}?download=1`}
                                download
                                className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11px] hover:bg-muted"
                              >
                                <Download className="size-3" />
                                下载
                              </a>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                    {task.parameters && Object.keys(task.parameters).length > 0 && (
                      <pre className="overflow-x-auto rounded-lg border border-border bg-card/60 p-3 font-mono text-[11px] text-muted-foreground">
                        {JSON.stringify(task.parameters, null, 2)}
                      </pre>
                    )}
                  </CollapsibleContent>
                </Collapsible>
              </CardContent>
            </Card>
          )}
        </div>

        <aside className="space-y-4">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b border-border py-3.5">
              <CardTitle className="text-sm">所属用户</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 py-4 text-xs">
              <div className="flex items-center gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent/15 text-xs font-semibold text-accent">
                  {task.owner.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 font-medium text-foreground">
                    <span className="truncate">{task.owner.name}</span>
                    {task.owner.role === "admin" && (
                      <Shield className="size-3 shrink-0 text-accent" />
                    )}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {task.owner.email}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  to={`/admin/tasks?ownerId=${encodeURIComponent(task.owner.id)}`}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11px] text-foreground hover:bg-muted"
                >
                  <ListChecks className="size-3" />
                  TA 的任务
                </Link>
                <Link
                  to={`/admin/assets?ownerId=${encodeURIComponent(task.owner.id)}`}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11px] text-foreground hover:bg-muted"
                >
                  <FolderOpen className="size-3" />
                  TA 的资产
                </Link>
              </div>
            </CardContent>
          </Card>

          <Card className="gap-0 py-0">
            <CardHeader className="border-b border-border py-3.5">
              <CardTitle className="text-sm">执行信息</CardTitle>
            </CardHeader>
            <CardContent className="py-4">
              <dl className="space-y-3 text-xs">
                <div>
                  <dt className="text-[11px] text-muted-foreground">模型部署</dt>
                  <dd className="mt-0.5 font-medium text-foreground">{task.deploymentName}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-muted-foreground">部署标识</dt>
                  <dd className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {task.deploymentId}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-muted-foreground">创建时间</dt>
                  <dd className="mt-0.5 text-foreground">{formatTime(task.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-muted-foreground">完成时间</dt>
                  <dd className="mt-0.5 text-foreground">
                    {task.completedAt ? formatTime(task.completedAt) : "尚未完成"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-muted-foreground">执行中取消</dt>
                  <dd className="mt-0.5 text-muted-foreground">
                    {task.supportsCancel ? "支持合作式取消" : "服务未声明支持"}
                  </dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          <Card className="gap-0 py-0">
            <CardHeader className="border-b border-border py-3.5">
              <CardTitle className="text-sm">事件时间线</CardTitle>
            </CardHeader>
            <CardContent className="py-4">
              {events.error && <ErrorNotice error={events.error} />}
              <div className="space-y-3">
                {events.data?.items.map((event) => (
                  <div key={event.id} className="flex items-start gap-2.5 text-xs">
                    <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
                      <Check className="size-2.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <code className="block text-[11px] text-foreground">{event.message}</code>
                      <span className="text-[10px] text-muted-foreground">
                        {formatTime(event.createdAt)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>

      <ConfirmModal
        open={confirmDelete}
        title="删除用户任务记录"
        description={`确定删除用户「${task.owner.name}（${task.owner.email}）」的此条任务记录？已保存到资产库的产出文件仍会保留。`}
        confirmLabel="确认删除"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
