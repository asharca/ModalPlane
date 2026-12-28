import type { AdminAssetSnapshot, AdminUserSnapshot } from "@modalplane/core/types";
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
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ConfirmModal, Empty, ErrorNotice, Loading, PageHeading } from "@/components/common.tsx";
import {
  AnimatedSelect,
  AnimatedSelectContent,
  AnimatedSelectItem,
  AnimatedSelectTrigger,
  AnimatedSelectValue,
} from "@/components/motion/animated-select";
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
import { formatBytes, formatTime, message, request } from "@/lib/api.ts";
import { useToast } from "@/lib/toast.tsx";

type AssetKindFilter = "all" | "image" | "audio" | "video" | "document" | "text";
const PAGE_SIZE = 24;
const adminAssetUrl = (assetId: string) => `/api/v1/admin/assets/${assetId}/download`;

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

export function AdminAssets() {
  const client = useQueryClient();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const ownerFilter = searchParams.get("ownerId") ?? "all";
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<AssetKindFilter>("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [previewMedia, setPreviewMedia] = useState<AdminAssetSnapshot | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AdminAssetSnapshot | null>(null);

  const setOwnerFilter = (nextOwnerId: string) => {
    const next = new URLSearchParams(searchParams);
    if (!nextOwnerId || nextOwnerId === "all") next.delete("ownerId");
    else next.set("ownerId", nextOwnerId);
    setSearchParams(next, { replace: true });
    setPage(1);
  };

  const usersQuery = useQuery({
    queryKey: ["admin", "users", "filter-list"],
    queryFn: ({ signal }) =>
      request<{ items: AdminUserSnapshot[]; total: number }>("/api/v1/admin/users?limit=100", {
        signal,
      }),
  });

  const offset = (page - 1) * PAGE_SIZE;
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (ownerFilter !== "all") params.set("ownerId", ownerFilter);
  if (kind !== "all") params.set("kind", kind);
  if (search.trim()) params.set("q", search.trim());

  const query = useQuery({
    queryKey: ["admin", "assets", page, ownerFilter, kind, search],
    queryFn: ({ signal }) =>
      request<{ items: AdminAssetSnapshot[]; total: number }>(
        `/api/v1/admin/assets?${params.toString()}`,
        { signal },
      ),
  });

  const remove = useMutation({
    mutationFn: (id: string) => request(`/api/v1/admin/assets/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setConfirmDelete(null);
      toast.success("已删除文件资产");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "assets"] }),
        client.invalidateQueries({ queryKey: ["admin", "overview"] }),
        client.invalidateQueries({ queryKey: ["admin", "users"] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
    },
    onError: (err) => toast.error("删除失败", message(err)),
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const users = usersQuery.data?.items ?? [];
  const selectedOwner = users.find((u) => u.id === ownerFilter);

  const lightboxImages: LightboxImage[] = useMemo(
    () =>
      items
        .filter((a) => a.status === "ready" && a.mimeType?.startsWith("image/"))
        .map((a) => ({
          id: a.id,
          src: adminAssetUrl(a.id),
          alt: a.filename,
          width: 1024,
          height: 1024,
          caption: `${a.filename} · ${a.owner.name} · ${formatBytes(a.byteSize)}`,
        })),
    [items],
  );

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="ADMIN · GLOBAL ASSETS"
        title="全站资产"
        detail="跨账户浏览与预览所有用户上传及生成的媒体文件；被任务引用的文件受保护不可删除。"
      >
        {ownerFilter !== "all" && (
          <Button type="button" variant="secondary" size="sm" onClick={() => setOwnerFilter("all")}>
            <X className="size-3.5" />
            清除用户筛选{selectedOwner ? `：${selectedOwner.name}` : ""}
          </Button>
        )}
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <Input
              leftIcon={<Search className="size-3.5" />}
              placeholder="搜索文件名、用户名或邮箱…"
              value={search}
              onChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
            />
          </div>
          <div className="w-48">
            <AnimatedSelect
              value={ownerFilter}
              onValueChange={setOwnerFilter}
              className="block w-full"
            >
              <AnimatedSelectTrigger className="w-full" ariaLabel="按用户筛选">
                <AnimatedSelectValue />
              </AnimatedSelectTrigger>
              <AnimatedSelectContent>
                <AnimatedSelectItem value="all" label="全部用户" />
                {users.map((u) => (
                  <AnimatedSelectItem key={u.id} value={u.id} label={`${u.name} (${u.email})`} />
                ))}
              </AnimatedSelectContent>
            </AnimatedSelect>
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
        <Card>
          <CardContent>
            <Empty
              title="没有匹配的全站资产"
              detail="当前筛选条件下没有找到文件资产，请尝试切换类型、用户或搜索词。"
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
            const url = adminAssetUrl(asset.id);

            return (
              <Card
                key={asset.id}
                size="compact"
                className="flex flex-col gap-0 overflow-hidden py-0"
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

                <CardHeader className="space-y-1.5 py-3">
                  <CardTitle className="truncate text-xs" title={asset.filename}>
                    {asset.filename}
                  </CardTitle>
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                    <code className="truncate">{asset.mimeType ?? "未校验"}</code>
                    <span className="shrink-0">{formatBytes(asset.byteSize)}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOwnerFilter(asset.owner.id)}
                    className="flex w-full items-center gap-1 truncate text-left text-[10px] text-muted-foreground hover:text-accent"
                    title={`仅看 ${asset.owner.email} 的资产`}
                  >
                    <span className="truncate font-medium text-foreground/80">
                      {asset.owner.name}
                    </span>
                    {asset.owner.role === "admin" && (
                      <Shield className="size-2.5 shrink-0 text-accent" />
                    )}
                    <span className="truncate">· {asset.owner.email}</span>
                  </button>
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
        <Card className="gap-0 overflow-hidden py-0">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3">文件名称</th>
                    <th className="px-4 py-3">所属用户</th>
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
                    const isImg = asset.status === "ready" && asset.mimeType?.startsWith("image/");
                    const isAudioOrVideo =
                      asset.status === "ready" &&
                      (asset.mimeType?.startsWith("audio/") ||
                        asset.mimeType?.startsWith("video/"));
                    const url = adminAssetUrl(asset.id);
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
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setOwnerFilter(asset.owner.id)}
                            className="group block max-w-[180px] text-left"
                            title={`仅看 ${asset.owner.email} 的资产`}
                          >
                            <span className="flex items-center gap-1 truncate font-medium text-foreground group-hover:text-accent">
                              <span className="truncate">{asset.owner.name}</span>
                              {asset.owner.role === "admin" && (
                                <Shield className="size-3 shrink-0 text-accent" />
                              )}
                            </span>
                            <span className="block truncate text-[10px] text-muted-foreground">
                              {asset.owner.email}
                            </span>
                          </button>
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
                            {(isImg || isAudioOrVideo) && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`预览 ${asset.filename}`}
                                onClick={() =>
                                  isImg ? setLightboxId(asset.id) : setPreviewMedia(asset)
                                }
                              >
                                <Eye className="size-3.5" />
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
          label="全站资产图片预览"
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
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {previewMedia.filename}
                </h2>
                <p className="truncate text-[11px] text-muted-foreground">
                  {previewMedia.owner.name} · {previewMedia.owner.email}
                </p>
              </div>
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
              <audio controls src={adminAssetUrl(previewMedia.id)} className="w-full">
                <track kind="captions" />
              </audio>
            ) : (
              <video
                controls
                src={adminAssetUrl(previewMedia.id)}
                className="aspect-video w-full rounded-xl bg-black"
              >
                <track kind="captions" />
              </video>
            )}
          </div>
        )}
      </MorphingModal>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="删除用户文件资产"
        description={`确定永久删除用户「${confirmDelete?.owner.name}（${confirmDelete?.owner.email}）」的未被引用文件「${confirmDelete?.filename}」？此操作不可撤销。`}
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
