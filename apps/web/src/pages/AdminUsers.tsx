import type {
  AdminOverviewSnapshot,
  AdminUserSnapshot,
  AdminUserSummary,
  UserRole,
} from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, ListChecks, Search, Shield, ShieldOff, User as UserIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmModal, Empty, ErrorNotice, Loading, PageHeading } from "@/components/common.tsx";
import { Button } from "@/components/motion/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { Pagination } from "@/components/motion/pagination";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { formatBytes, formatTime, jsonRequest, message, request } from "@/lib/api.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

const PAGE_SIZE = 20;

export function AdminUsers() {
  const currentUser = useUser();
  const client = useQueryClient();
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [roleFilter, setRoleFilter] = useState<"all" | UserRole>("all");
  const [search, setSearch] = useState("");
  const [confirmRoleChange, setConfirmRoleChange] = useState<{
    user: AdminUserSnapshot;
    nextRole: UserRole;
  } | null>(null);

  const overviewQuery = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: ({ signal }) => request<AdminOverviewSnapshot>("/api/v1/admin/overview", { signal }),
  });

  const offset = (page - 1) * PAGE_SIZE;
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (roleFilter !== "all") params.set("role", roleFilter);
  if (search.trim()) params.set("q", search.trim());

  const query = useQuery({
    queryKey: ["admin", "users", page, roleFilter, search],
    queryFn: ({ signal }) =>
      request<{ items: AdminUserSnapshot[]; total: number }>(
        `/api/v1/admin/users?${params.toString()}`,
        { signal },
      ),
  });

  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: UserRole }) =>
      jsonRequest<AdminUserSummary>(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/role`,
        { role },
        {},
        "PUT",
      ),
    onSuccess: async (updated) => {
      setConfirmRoleChange(null);
      toast.success(
        "已更新账户角色",
        `${updated.name} 当前为${updated.role === "admin" ? "管理员" : "普通成员"}。`,
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "users"] }),
        client.invalidateQueries({ queryKey: ["admin", "overview"] }),
      ]);
    },
    onError: (err) => toast.error("角色更新失败", message(err)),
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const overview = overviewQuery.data;

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="ADMIN · USERS & QUOTAS"
        title="用户与配额"
        detail="查看所有注册账户的任务量、资产数量、存储占用与 API 密钥用量，并可管理管理员权限。"
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">注册用户总数</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-foreground">
              {overview ? overview.userCount : "—"}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">管理员数量</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-accent">
              {overview ? overview.adminCount : "—"}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">全站资产总数</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-foreground">
              {overview ? overview.assetCount : "—"}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">全站存储占用</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-foreground">
              {overview ? formatBytes(overview.storageBytes) : "—"}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={roleFilter}
          onValueChange={(v) => {
            setRoleFilter(v as "all" | UserRole);
            setPage(1);
          }}
          variant="pill"
        >
          <TabsList>
            <TabsTrigger value="all">全部角色</TabsTrigger>
            <TabsTrigger value="admin">管理员</TabsTrigger>
            <TabsTrigger value="user">普通成员</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="w-60">
          <Input
            leftIcon={<Search className="size-3.5" />}
            placeholder="搜索用户名或邮箱…"
            value={search}
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
          />
        </div>
      </div>

      <Card className="gap-0 overflow-hidden py-0">
        <CardContent className="p-0">
          {query.isPending ? (
            <Loading />
          ) : query.error ? (
            <div className="p-5">
              <ErrorNotice error={query.error} />
            </div>
          ) : !items.length ? (
            <Empty title="没有匹配的用户" detail="请调整角色筛选条件或搜索关键词。" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3">用户</th>
                    <th className="px-4 py-3">角色</th>
                    <th className="px-4 py-3">任务（活跃 / 总计）</th>
                    <th className="px-4 py-3">资产与存储</th>
                    <th className="px-4 py-3">API 密钥</th>
                    <th className="px-4 py-3">注册时间</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const nextRole: UserRole = u.role === "admin" ? "user" : "admin";
                    return (
                      <tr key={u.id} className="transition-colors hover:bg-muted/30">
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2.5">
                            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent/15 text-[11px] font-semibold text-accent">
                              {u.name.slice(0, 1).toUpperCase()}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium text-foreground">
                                <span className="truncate">{u.name}</span>
                                {isSelf && (
                                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    当前登录
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-muted-foreground">
                                {u.email}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          {u.role === "admin" ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                              <Shield className="size-3" />
                              管理员
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                              <UserIcon className="size-3" />
                              普通成员
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 tabular-nums">
                          <span
                            className={
                              u.stats.activeTasks > 0
                                ? "font-semibold text-accent"
                                : "text-muted-foreground"
                            }
                          >
                            {u.stats.activeTasks}
                          </span>
                          <span className="text-muted-foreground"> / {u.stats.totalTasks}</span>
                        </td>
                        <td className="px-4 py-3.5 tabular-nums">
                          <div className="font-medium text-foreground">
                            {formatBytes(u.stats.storageBytes)}
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {u.stats.assetCount} 个文件
                          </div>
                        </td>
                        <td className="px-4 py-3.5 tabular-nums text-muted-foreground">
                          {u.stats.apiKeyCount}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap text-muted-foreground">
                          {formatTime(u.createdAt)}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex items-center justify-end gap-1.5">
                            <Link
                              to={`/admin/tasks?ownerId=${encodeURIComponent(u.id)}`}
                              className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11px] text-foreground hover:bg-muted"
                            >
                              <ListChecks className="size-3" />
                              任务
                            </Link>
                            <Link
                              to={`/admin/assets?ownerId=${encodeURIComponent(u.id)}`}
                              className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11px] text-foreground hover:bg-muted"
                            >
                              <FolderOpen className="size-3" />
                              资产
                            </Link>
                            <Button
                              type="button"
                              variant={u.role === "admin" ? "outline" : "secondary"}
                              size="sm"
                              disabled={isSelf || roleMutation.isPending}
                              title={isSelf ? "不能取消当前登录账号自身的管理员权限" : undefined}
                              onClick={() => setConfirmRoleChange({ user: u, nextRole })}
                            >
                              {u.role === "admin" ? (
                                <>
                                  <ShieldOff className="size-3" />
                                  降为成员
                                </>
                              ) : (
                                <>
                                  <Shield className="size-3" />
                                  设为管理员
                                </>
                              )}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">
            共 {total} 位用户 · 第 {page} / {totalPages} 页
          </span>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmRoleChange)}
        title={confirmRoleChange?.nextRole === "admin" ? "授予管理员权限" : "降级为普通成员"}
        description={
          confirmRoleChange?.nextRole === "admin"
            ? `确定将「${confirmRoleChange?.user.name}（${confirmRoleChange?.user.email}）」设为管理员？管理员可以访问全站任务、资产、用户与模型配置管理后台。`
            : `确定将管理员「${confirmRoleChange?.user.name}（${confirmRoleChange?.user.email}）」降为普通成员？降级后将无法访问管理后台。`
        }
        confirmLabel={confirmRoleChange?.nextRole === "admin" ? "确认设为管理员" : "确认降级"}
        confirmVariant={confirmRoleChange?.nextRole === "admin" ? "primary" : "destructive"}
        busy={roleMutation.isPending}
        onClose={() => setConfirmRoleChange(null)}
        onConfirm={() => {
          if (confirmRoleChange) {
            roleMutation.mutate({
              userId: confirmRoleChange.user.id,
              role: confirmRoleChange.nextRole,
            });
          }
        }}
      />
    </div>
  );
}
