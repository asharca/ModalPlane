import { isTerminal } from "@modalplane/core/policy";
import type { PublicDeployment, ResultOutput, TaskSnapshot } from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  RotateCcw,
  Send,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import { errorCodeMessage, formatBytes, formatTime, request } from "@/lib/api.ts";
import { compatibleOperationsForAsset, operationMeta } from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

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

function OutputBlock({
  output,
  models,
  onReuseAsset,
  onReuseText,
}: {
  output: ResultOutput;
  models: PublicDeployment[];
  onReuseAsset: (assetId: string, deployment: PublicDeployment, slotName: string) => void;
  onReuseText: (text: string) => void;
}) {
  const inlineUrl = `/api/v1/assets/${output.assetId}/download`;
  const downloadUrl = `${inlineUrl}?download=1`;
  const compatible = useMemo(
    () => compatibleOperationsForAsset(output.mimeType, 1, models),
    [models, output.mimeType],
  );

  return (
    <Card variant="outlined" size="compact" className="gap-0 overflow-hidden py-0">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border py-3.5">
        <div className="min-w-0">
          <CardTitle className="truncate text-xs">{output.filename}</CardTitle>
          <p className="text-[10px] text-muted-foreground">{output.mimeType}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {output.preview && <CopyTextButton text={output.preview} />}
          {output.preview && (output.kind === "text" || output.kind === "document") && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onReuseText(output.preview!)}
            >
              <Send className="size-3.5" />
              文本送入工作台
            </Button>
          )}
          {compatible.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                onReuseAsset(output.assetId, compatible[0].deployment, compatible[0].slotName)
              }
            >
              <Send className="size-3.5" />
              用作 {operationMeta(compatible[0].deployment.operation).label} 输入
            </Button>
          )}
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

export function TaskDetail() {
  const { id } = useParams();
  const user = useUser();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const modelsQuery = useQuery({
    queryKey: ["models", user.id],
    queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }),
  });

  const query = useQuery({
    queryKey: ["task", user.id, id],
    queryFn: ({ signal }) => request<TaskSnapshot>(`/api/v1/tasks/${id}`, { signal }),
    refetchInterval: (q) => (q.state.data && isTerminal(q.state.data.status) ? false : 2000),
  });

  const terminalStatus = query.data && isTerminal(query.data.status);
  useEffect(() => {
    if (!terminalStatus) return;
    void client.invalidateQueries({ queryKey: ["me"] });
    void client.invalidateQueries({ queryKey: ["assets", user.id] });
  }, [client, terminalStatus, user.id]);

  const events = useQuery({
    queryKey: ["task-events", user.id, id, query.data?.status],
    queryFn: () =>
      request<{ items: { id: string; message: string; createdAt: string }[] }>(
        `/api/v1/tasks/${id}/events`,
      ),
    refetchInterval: query.data && isTerminal(query.data.status) ? false : 3000,
  });

  const cancel = useMutation({
    mutationFn: () => request<TaskSnapshot>(`/api/v1/tasks/${id}/cancel`, { method: "POST" }),
    onSuccess: async () => {
      toast.info("已提交取消请求");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["task", user.id, id] }),
        client.invalidateQueries({ queryKey: ["tasks", user.id] }),
      ]);
    },
    onError: (err) => toast.error("取消失败", String(err)),
  });

  const remove = useMutation({
    mutationFn: () => request(`/api/v1/tasks/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      toast.success("任务已删除");
      await client.invalidateQueries({ queryKey: ["tasks", user.id] });
      navigate("/tasks", { replace: true });
    },
    onError: (err) => toast.error("删除失败", String(err)),
  });

  if (query.isPending) return <Loading />;
  if (query.error || !query.data) return <ErrorNotice error={query.error} />;

  const task = query.data;
  const models = modelsQuery.data?.items ?? [];
  const meta = operationMeta(task.operation, models);
  const terminal = isTerminal(task.status);
  const outputs = task.result?.outputs ?? [];
  const imageOutputs = outputs.filter((o) => o.kind === "image");
  const otherOutputs = outputs.filter((o) => o.kind !== "image");
  const lightboxImages: LightboxImage[] = imageOutputs.map((img) => ({
    id: img.assetId,
    src: `/api/v1/assets/${img.assetId}/download`,
    alt: img.filename,
    width: 1024,
    height: 1024,
    caption: img.filename,
  }));

  const rerunInWorkspace = () => {
    const q = new URLSearchParams({ operation: task.operation, deploymentId: task.deploymentId });
    const firstText = task.inputs?.find((i) => i.type === "text");
    const firstAsset = task.inputs?.find((i) => i.type === "asset");
    if (firstText && firstText.type === "text") {
      q.set("text", firstText.text);
      q.set("slot", firstText.slot);
    }
    if (firstAsset && firstAsset.type === "asset") {
      q.set("assetId", firstAsset.assetId);
      q.set("slot", firstAsset.slot);
    }
    navigate(`/workspace?${q.toString()}`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/tasks"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          返回任务中心
        </Link>
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={rerunInWorkspace}>
            <RotateCcw className="size-3.5" />
            在工作台重新载入
          </Button>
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
              取消任务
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
              删除
            </Button>
          )}
        </div>
      </div>

      <PageHeading
        eyebrow="TASK EXECUTION DETAIL"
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
                        {lightboxImages.map((img) => {
                          const out = imageOutputs.find((o) => o.assetId === img.id)!;
                          const compat = compatibleOperationsForAsset(out.mimeType, 1, models);
                          return (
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
                                <div className="flex items-center gap-1">
                                  {compat.length > 0 && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() =>
                                        navigate(
                                          `/workspace?operation=${encodeURIComponent(compat[0].deployment.operation)}&deploymentId=${encodeURIComponent(compat[0].deployment.id)}&assetId=${img.id}&slot=${encodeURIComponent(compat[0].slotName)}`,
                                        )
                                      }
                                    >
                                      <Send className="size-3" />
                                      复用
                                    </Button>
                                  )}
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
                            </div>
                          );
                        })}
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
                <OutputBlock
                  key={output.assetId}
                  output={output}
                  models={models}
                  onReuseAsset={(assetId, dep, slotName) =>
                    navigate(
                      `/workspace?operation=${encodeURIComponent(dep.operation)}&deploymentId=${encodeURIComponent(dep.id)}&assetId=${assetId}&slot=${encodeURIComponent(slotName)}`,
                    )
                  }
                  onReuseText={(txt) =>
                    navigate(`/workspace?text=${encodeURIComponent(txt.slice(0, 4000))}`)
                  }
                />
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
                <p className="max-w-md text-[11px] text-muted-foreground">
                  为防止重复扣费或副作用，系统不会自动重放非幂等模型调用。
                </p>
                <RouterButtonLink to="/workspace" className="mt-2">
                  返回工作台
                </RouterButtonLink>
              </CardContent>
            </Card>
          ) : task.status === "canceled" ? (
            <Card>
              <CardContent>
                <Empty title="任务已取消" detail="本次执行已终止，没有保存最终输出。" action />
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
                            {inp.byteSize !== undefined && (
                              <span className="text-[11px] text-muted-foreground">
                                {formatBytes(inp.byteSize)}
                              </span>
                            )}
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
        title="删除此任务记录"
        description="删除后任务事件记录将被清除，已保存到媒体资产库的产出文件仍会保留。"
        confirmLabel="确认删除"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
