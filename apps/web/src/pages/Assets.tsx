import type { AssetSnapshot, PublicDeployment } from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  Download,
  Eye,
  File as FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Search,
  Send,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useDropzone } from "react-dropzone";
import { useNavigate } from "react-router-dom";
import { ConfirmModal, Empty, ErrorNotice, Loading, PageHeading } from "@/components/common.tsx";
import { Button } from "@/components/motion/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import {
  ImageViewer,
  ImageViewerCaption,
  ImageViewerClose,
  ImageViewerContent,
  ImageViewerCounter,
  ImageViewerNext,
  ImageViewerPrevious,
  type LightboxImage,
} from "@/components/motion/morphing-lightbox";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { Pagination } from "@/components/motion/pagination";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import {
  formatBytes,
  formatQuotaBytes,
  formatQuotaCount,
  formatTime,
  jsonRequest,
  message,
  request,
} from "@/lib/api.ts";
import { compatibleOperationsForAsset, operationLabel } from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

type AssetKindFilter = "all" | "image" | "audio" | "video" | "document" | "text";
const PAGE_SIZE = 24;

function assetIcon(mimeType: string | null) {
  if (!mimeType) return FileIcon;
  if (mimeType.startsWith("image/")) return ImageIcon;
  if (mimeType.startsWith("audio/")) return AudioLines;
  if (mimeType.startsWith("video/")) return Film;
  if (mimeType.startsWith("text/") || mimeType === "application/pdf") return FileText;
  return FileIcon;
}

const statusMap: Record<string, string> = {
  ready: "可用",
  pending: "待上传",
  uploading: "上传中",
  rejected: "已拒绝",
};

export function Assets() {
  const user = useUser();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<AssetKindFilter>("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>();
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [previewMedia, setPreviewMedia] = useState<AssetSnapshot | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AssetSnapshot | null>(null);

  const offset = (page - 1) * PAGE_SIZE;
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (kind !== "all") params.set("kind", kind);
  if (search.trim()) params.set("q", search.trim());

  const query = useQuery({
    queryKey: ["assets", user.id, page, kind, search],
    queryFn: () =>
      request<{ items: AssetSnapshot[]; total: number }>(`/api/v1/assets?${params.toString()}`),
  });

  const modelsQuery = useQuery({
    queryKey: ["models", user.id],
    queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => request(`/api/v1/assets/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setConfirmDelete(null);
      toast.success("文件已删除");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["assets", user.id] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
    },
    onError: (err) => toast.error("删除失败", message(err)),
  });

  const handleUpload = async (files: File[]) => {
    if (!files.length || uploading) return;
    setUploading(true);
    setUploadError(undefined);
    try {
      for (const file of files) {
        const pending = await jsonRequest<{ asset: AssetSnapshot; uploadUrl: string }>(
          "/api/v1/uploads",
          { filename: file.name, byteSize: file.size },
        );
        await request<AssetSnapshot>(pending.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
        });
      }
      setUploadOpen(false);
      toast.success("上传完成", `已加入 ${files.length} 个媒体资产`);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["assets", user.id] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
    } catch (err) {
      setUploadError(err);
    } finally {
      setUploading(false);
    }
  };

  const dropzone = useDropzone({
    multiple: true,
    disabled: uploading,
    maxSize: user.quotas.maxUploadBytes ?? undefined,
    onDrop: (accepted, rejected) => {
      if (rejected.length && user.quotas.maxUploadBytes !== null) {
        setUploadError(
          new Error(`文件超过单文件上限 ${formatBytes(user.quotas.maxUploadBytes)}。`),
        );
        return;
      }
      void handleUpload(accepted);
    },
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const models = modelsQuery.data?.items ?? [];

  const lightboxImages: LightboxImage[] = useMemo(
    () =>
      items
        .filter((a) => a.status === "ready" && a.mimeType?.startsWith("image/"))
        .map((a) => ({
          id: a.id,
          src: `/api/v1/assets/${a.id}/download`,
          alt: a.filename,
          width: 1024,
          height: 1024,
          caption: `${a.filename} · ${formatBytes(a.byteSize)}`,
        })),
    [items],
  );

  const sendToWorkspace = (asset: AssetSnapshot) => {
    const compat = compatibleOperationsForAsset(asset.mimeType, asset.byteSize, models);
    if (!compat.length) {
      toast.info("暂无兼容的模型部署", "请先在模型目录或模型配置中启用对应类型的模型。");
      return;
    }
    const target = compat[0];
    navigate(
      `/workspace?operation=${encodeURIComponent(target.deployment.operation)}&deploymentId=${encodeURIComponent(target.deployment.id)}&assetId=${asset.id}&slot=${encodeURIComponent(target.slotName)}`,
    );
  };

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="ASSET LIBRARY"
        title="媒体资产库"
        detail="管理账户下的原始文件与任务生成产物。正在被任务引用的文件受保护不可删除。"
      >
        <div className="flex items-center gap-2">
          <span className="rounded-full border border-border bg-card px-3 py-1 text-[11px] text-muted-foreground tabular-nums">
            {user.quotas.assetCount} / {formatQuotaCount(user.quotas.maxAssets)} 个文件
          </span>
          <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
            <UploadCloud className="size-3.5" />
            上传文件
          </Button>
        </div>
      </PageHeading>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={kind}
          onValueChange={(v) => {
            setKind(v as AssetKindFilter);
            setPage(1);
          }}
          variant="pill"
        >
          <TabsList>
            <TabsTrigger value="all">全部</TabsTrigger>
            <TabsTrigger value="image">图片</TabsTrigger>
            <TabsTrigger value="audio">音频</TabsTrigger>
            <TabsTrigger value="video">视频</TabsTrigger>
            <TabsTrigger value="document">文档</TabsTrigger>
            <TabsTrigger value="text">文本</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex items-center gap-2">
          <div className="w-52">
            <Input
              leftIcon={<Search className="size-3.5" />}
              placeholder="搜索文件名…"
              value={search}
              onChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
            />
          </div>
          <div className="inline-flex rounded-full border border-border bg-card p-0.5">
            <Button
              type="button"
              variant={viewMode === "grid" ? "secondary" : "ghost"}
              size="icon"
              aria-label="网格视图"
              onClick={() => setViewMode("grid")}
            >
              <LayoutGrid className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant={viewMode === "list" ? "secondary" : "ghost"}
              size="icon"
              aria-label="列表视图"
              onClick={() => setViewMode("list")}
            >
              <List className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorNotice error={query.error} />
      ) : !items.length ? (
        <Card className="mp-surface-elevated">
          <CardContent>
            <Empty
              title="没有匹配的文件资产"
              detail="点击右上角直接上传文件，或在工作台执行多模态任务自动保存产物。"
              action
            />
          </CardContent>
        </Card>
      ) : viewMode === "grid" ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((asset) => {
            const Icon = assetIcon(asset.mimeType);
            const isImg = asset.status === "ready" && asset.mimeType?.startsWith("image/");
            const isAudioOrVideo =
              asset.status === "ready" &&
              (asset.mimeType?.startsWith("audio/") || asset.mimeType?.startsWith("video/"));
            const compat = compatibleOperationsForAsset(asset.mimeType, asset.byteSize, models);
            const url = `/api/v1/assets/${asset.id}/download`;

            return (
              <Card
                key={asset.id}
                size="compact"
                className="mp-surface-elevated flex flex-col gap-0 overflow-hidden py-0 transition-all duration-200 hover:-translate-y-0.5 hover:border-border-strong"
              >
                <div className="relative flex h-36 items-center justify-center overflow-hidden border-b border-border bg-muted/40">
                  {isImg ? (
                    <button
                      type="button"
                      onClick={() => setLightboxId(asset.id)}
                      className="h-full w-full overflow-hidden"
                      aria-label={`预览 ${asset.filename}`}
                    >
                      <img
                        src={url}
                        alt={asset.filename}
                        className="h-full w-full object-cover transition-transform duration-300 hover:scale-105"
                      />
                    </button>
                  ) : (
                    <Icon className="size-8 text-muted-foreground" />
                  )}
                  <span className="absolute top-2 right-2 rounded-md border border-border bg-card/85 px-1.5 py-0.5 text-[10px] text-foreground backdrop-blur">
                    {statusMap[asset.status] ?? asset.status}
                  </span>
                </div>

                <CardHeader className="py-3">
                  <CardTitle className="truncate text-xs" title={asset.filename}>
                    {asset.filename}
                  </CardTitle>
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                    <code className="truncate">{asset.mimeType ?? "未校验"}</code>
                    <span className="shrink-0">{formatBytes(asset.byteSize)}</span>
                  </div>
                </CardHeader>

                <CardFooter className="mt-auto flex items-center justify-between gap-1 pt-0 pb-3">
                  <div className="flex items-center gap-1">
                    {(isImg || isAudioOrVideo) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`预览 ${asset.filename}`}
                        onClick={() => (isImg ? setLightboxId(asset.id) : setPreviewMedia(asset))}
                      >
                        <Eye className="size-3.5" />
                      </Button>
                    )}
                    {asset.status === "ready" && compat.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        title={`送入 ${operationLabel(compat[0].deployment.operation)}`}
                        onClick={() => sendToWorkspace(asset)}
                      >
                        <Send className="size-3" />
                        处理
                      </Button>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {asset.status === "ready" && (
                      <a
                        href={`${url}?download=1`}
                        download
                        aria-label={`下载 ${asset.filename}`}
                        className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Download className="size-3.5" />
                      </a>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={remove.isPending || asset.status === "uploading"}
                      aria-label={`删除 ${asset.filename}`}
                      onClick={() => setConfirmDelete(asset)}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  </div>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="mp-surface-elevated gap-0 overflow-hidden py-0">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3">文件名称</th>
                    <th className="px-4 py-3">真实格式</th>
                    <th className="px-4 py-3">大小</th>
                    <th className="px-4 py-3">状态</th>
                    <th className="px-4 py-3">创建时间</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((asset) => {
                    const Icon = assetIcon(asset.mimeType);
                    const compat = compatibleOperationsForAsset(
                      asset.mimeType,
                      asset.byteSize,
                      models,
                    );
                    const url = `/api/v1/assets/${asset.id}/download`;
                    return (
                      <tr key={asset.id} className="hover:bg-muted/30">
                        <td className="px-4 py-3">
                          <div className="flex max-w-xs items-center gap-2">
                            <Icon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate font-medium text-foreground">
                              {asset.filename}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          <code>{asset.mimeType ?? "尚未验证"}</code>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {formatBytes(asset.byteSize)}
                        </td>
                        <td className="px-4 py-3">{statusMap[asset.status] ?? asset.status}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                          {formatTime(asset.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            {asset.status === "ready" && compat.length > 0 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => sendToWorkspace(asset)}
                              >
                                <Send className="size-3" />
                                处理
                              </Button>
                            )}
                            {asset.status === "ready" && (
                              <a
                                href={`${url}?download=1`}
                                download
                                aria-label={`下载 ${asset.filename}`}
                                className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                <Download className="size-3.5" />
                              </a>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              disabled={remove.isPending || asset.status === "uploading"}
                              aria-label={`删除 ${asset.filename}`}
                              onClick={() => setConfirmDelete(asset)}
                            >
                              <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">
            共 {total} 个资产 · 第 {page} / {totalPages} 页
          </span>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      )}

      {lightboxImages.length > 0 && (
        <ImageViewer
          images={lightboxImages}
          value={lightboxId}
          onValueChange={setLightboxId}
          label="资产图片预览"
        >
          <ImageViewerContent>
            <ImageViewerClose />
            <ImageViewerPrevious />
            <ImageViewerCounter />
            <ImageViewerCaption />
            <ImageViewerNext />
          </ImageViewerContent>
        </ImageViewer>
      )}

      <MorphingModal
        viewId={previewMedia ? "media-preview" : null}
        onClose={() => setPreviewMedia(null)}
        placement="center"
        ariaLabel={previewMedia?.filename ?? "媒体预览"}
        className="max-w-xl"
      >
        {previewMedia && (
          <div data-view="media-preview" className="space-y-4 p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="truncate text-sm font-semibold text-foreground">
                {previewMedia.filename}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭预览"
                onClick={() => setPreviewMedia(null)}
              >
                <X className="size-4" />
              </Button>
            </div>
            {previewMedia.mimeType?.startsWith("audio/") ? (
              <audio controls src={`/api/v1/assets/${previewMedia.id}/download`} className="w-full">
                <track kind="captions" />
              </audio>
            ) : (
              <video
                controls
                src={`/api/v1/assets/${previewMedia.id}/download`}
                className="aspect-video w-full rounded-xl bg-black"
              >
                <track kind="captions" />
              </video>
            )}
          </div>
        )}
      </MorphingModal>

      <MorphingModal
        viewId={uploadOpen ? "upload" : null}
        onClose={() => (!uploading ? setUploadOpen(false) : undefined)}
        placement="center"
        ariaLabel="上传媒体资产"
        className="max-w-lg"
      >
        <div data-view="upload" className="space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-foreground">上传到私有资产库</h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={uploading}
              aria-label="关闭上传弹窗"
              onClick={() => setUploadOpen(false)}
            >
              <X className="size-4" />
            </Button>
          </div>
          <div
            {...dropzone.getRootProps()}
            className="flex min-h-48 cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-muted/40 p-6 text-center hover:border-border-strong"
          >
            <input {...dropzone.getInputProps()} aria-label="选择要上传的文件" />
            <UploadCloud className="size-8 text-accent" />
            <div className="space-y-1">
              <p className="text-xs font-medium text-foreground">
                {uploading ? "正在校验并流式上传…" : "拖入多个文件或点击选择"}
              </p>
              <p className="text-[11px] text-muted-foreground">
                支持 PDF / Office / 图片 / 音频 / 视频 · 单文件上限{" "}
                {formatQuotaBytes(user.quotas.maxUploadBytes)}
              </p>
            </div>
          </div>
          {!!uploadError && <ErrorNotice error={uploadError} />}
        </div>
      </MorphingModal>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="删除文件资产"
        description={`确定永久删除未被任务引用的文件「${confirmDelete?.filename}」？此操作不可撤销。`}
        confirmLabel="确认删除"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) remove.mutate(confirmDelete.id);
        }}
      />
    </div>
  );
}
