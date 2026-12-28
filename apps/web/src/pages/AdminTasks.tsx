import { isTerminal } from "@modalplane/core/policy";
import type {
  AdminOverviewSnapshot,
  AdminTaskSnapshot,
  AdminUserSnapshot,
  TaskStatus,
} from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Search, Shield, Trash2, X, XCircle } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ConfirmModal,
  Empty,
  ErrorNotice,
  Loading,
  ModalityFlowBadge,
  PageHeading,
  Status,
} from "@/components/common.tsx";
import {
  AnimatedSelect,
  AnimatedSelectContent,
  AnimatedSelectItem,
  AnimatedSelectTrigger,
  AnimatedSelectValue,
} from "@/components/motion/animated-select";
import { Button } from "@/components/motion/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { Pagination } from "@/components/motion/pagination";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { formatBytes, formatTime, message, request } from "@/lib/api.ts";
import { knownOperations, operationMeta } from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";

const PAGE_SIZE = 20;

export function AdminTasks() {
  const client = useQueryClient();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const ownerFilter = searchParams.get("ownerId") ?? "all";
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<"all" | TaskStatus>("all");
  const [operationFilter, setOperationFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<AdminTaskSnapshot | null>(null);

  const setOwnerFilter = (nextOwnerId: string) => {
    const next = new URLSearchParams(searchParams);
    if (!nextOwnerId || nextOwnerId === "all") next.delete("ownerId");
    else next.set("ownerId", nextOwnerId);
    setSearchParams(next, { replace: true });
    setPage(1);
  };

  const overviewQuery = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: ({ signal }) => request<AdminOverviewSnapshot>("/api/v1/admin/overview", { signal }),
    refetchInterval: (q) => ((q.state.data?.activeTasks ?? 0) > 0 ? 4000 : 15000),
  });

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
  if (statusFilter !== "all") params.set("status", statusFilter);
  if (operationFilter !== "all") params.set("operation", operationFilter);
  if (search.trim()) params.set("q", search.trim());

  const query = useQuery({
    queryKey: ["admin", "tasks", page, ownerFilter, statusFilter, operationFilter, search],
    queryFn: ({ signal }) =>
      request<{ items: AdminTaskSnapshot[]; total: number }>(
        `/api/v1/admin/tasks?${params.toString()}`,
        { signal },
      ),
    refetchInterval: (q) =>
      q.state.data?.items.some((task) => !isTerminal(task.status)) ? 3000 : false,
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) =>
      request<AdminTaskSnapshot>(`/api/v1/admin/tasks/${id}/cancel`, { method: "POST" }),
    onSuccess: async () => {
      toast.info("已提交代取消请求");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "tasks"] }),
        client.invalidateQueries({ queryKey: ["admin", "overview"] }),
      ]);
    },
    onError: (err) => toast.error("取消失败", message(err)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => request(`/api/v1/admin/tasks/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setConfirmDelete(null);
      toast.success("已删除任务记录");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "tasks"] }),
        client.invalidateQueries({ queryKey: ["admin", "overview"] }),
        client.invalidateQueries({ queryKey: ["admin", "users"] }),
      ]);
    },
    onError: (err) => toast.error("删除失败", message(err)),
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const users = usersQuery.data?.items ?? [];
  const selectedOwner = users.find((u) => u.id === ownerFilter);
  const overview = overviewQuery.data;

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="ADMIN · GLOBAL TASKS"
        title="全站任务"
        detail="跨账户检索所有用户的多模态任务，查看执行详情与产物，并可代为取消进行中的任务或清理终态记录。"
      >
        {ownerFilter !== "all" && (
          <Button type="button" variant="secondary" size="sm" onClick={() => setOwnerFilter("all")}>
            <X className="size-3.5" />
            清除用户筛选{selectedOwner ? `：${selectedOwner.name}` : ""}
          </Button>
        )}
      </PageHeading>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">全站任务总数</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-foreground">
              {overview ? overview.totalTasks : "—"}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">进行中任务</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-accent">
              {overview ? overview.activeTasks : "—"}
            </div>
          </CardContent>
        </Card>
        <Card size="compact">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs text-muted-foreground">全站用户数</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold tabular-nums text-foreground">
              {overview ? overview.userCount : "—"}
            </div>
            {overview && (
              <p className="text-[11px] text-muted-foreground">含 {overview.adminCount} 位管理员</p>
            )}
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
            {overview && (
              <p className="text-[11px] text-muted-foreground">
                {overview.assetCount} 个资产 · {overview.enabledDeployments} 个部署
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={statusFilter}
          onValueChange={(v) => {
            setStatusFilter(v as "all" | TaskStatus);
            setPage(1);
          }}
          variant="pill"
        >
          <TabsList>
            <TabsTrigger value="all">全部</TabsTrigger>
            <TabsTrigger value="running">执行中</TabsTrigger>
            <TabsTrigger value="queued">排队中</TabsTrigger>
            <TabsTrigger value="succeeded">已完成</TabsTrigger>
            <TabsTrigger value="failed">失败</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <Input
              leftIcon={<Search className="size-3.5" />}
              placeholder="搜索标题、用户名或邮箱…"
              value={search}
              onChange={(value) => {
                setSearch(value);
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
          <div className="w-44">
            <AnimatedSelect
              value={operationFilter}
              onValueChange={(v) => {
                setOperationFilter(v);
                setPage(1);
              }}
              className="block w-full"
            >
              <AnimatedSelectTrigger className="w-full" ariaLabel="按能力筛选">
                <AnimatedSelectValue />
              </AnimatedSelectTrigger>
              <AnimatedSelectContent>
                <AnimatedSelectItem value="all" label="全部能力" />
                {knownOperations.map((op) => (
                  <AnimatedSelectItem key={op.operation} value={op.operation} label={op.label} />
                ))}
              </AnimatedSelectContent>
            </AnimatedSelect>
          </div>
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
            <Empty
              title="没有匹配的全站任务"
              detail="当前筛选条件下没有找到任务记录，请尝试切换用户、状态或搜索词。"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3">任务</th>
                    <th className="px-4 py-3">所属用户</th>
                    <th className="px-4 py-3">能力与模态</th>
                    <th className="px-4 py-3">模型部署</th>
                    <th className="px-4 py-3">状态</th>
                    <th className="px-4 py-3">创建时间</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((task) => {
                    const meta = operationMeta(task.operation);
                    const terminal = isTerminal(task.status);
                    const canCancel =
                      task.status === "queued" ||
                      (task.status === "running" && task.supportsCancel);
                    return (
                      <tr key={task.id} className="transition-colors hover:bg-muted/30">
                        <td className="px-4 py-3.5">
                          <Link
                            to={`/admin/tasks/${task.id}`}
                            className="block max-w-xs truncate font-medium text-foreground hover:text-primary"
                          >
                            {task.title || meta.label}
                          </Link>
                          <code className="text-[10px] text-muted-foreground">
                            {task.id.slice(0, 8)}
                          </code>
                        </td>
                        <td className="px-4 py-3.5">
                          <button
                            type="button"
                            onClick={() => setOwnerFilter(task.owner.id)}
                            className="group block max-w-[180px] text-left"
                            title={`仅看 ${task.owner.email} 的任务`}
                          >
                            <span className="flex items-center gap-1 truncate font-medium text-foreground group-hover:text-accent">
                              <span className="truncate">{task.owner.name}</span>
                              {task.owner.role === "admin" && (
                                <Shield className="size-3 shrink-0 text-accent" />
                              )}
                            </span>
                            <span className="block truncate text-[10px] text-muted-foreground">
                              {task.owner.email}
                            </span>
                          </button>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="space-y-1">
                            <div className="font-medium text-foreground/90">{meta.label}</div>
                            <ModalityFlowBadge
                              inputs={meta.inputModalities}
                              outputs={meta.outputModalities}
                            />
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-muted-foreground">{task.deploymentName}</td>
                        <td className="px-4 py-3.5">
                          <Status value={task.status} phase={task.phase} />
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap text-muted-foreground">
                          {formatTime(task.createdAt)}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex items-center justify-end gap-1">
                            {canCancel && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`取消任务 ${task.title}`}
                                disabled={cancelMutation.isPending}
                                onClick={() => cancelMutation.mutate(task.id)}
                              >
                                <XCircle className="size-4 text-amber-500" />
                              </Button>
                            )}
                            {terminal && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`删除任务 ${task.title}`}
                                onClick={() => setConfirmDelete(task)}
                              >
                                <Trash2 className="size-4 text-muted-foreground hover:text-destructive" />
                              </Button>
                            )}
                            <Link
                              to={`/admin/tasks/${task.id}`}
                              aria-label={`查看任务 ${task.title}`}
                              className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                              <ArrowUpRight className="size-4" />
                            </Link>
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
            共 {total} 条任务 · 第 {page} / {totalPages} 页
          </span>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="删除用户任务记录"
        description={`确定删除用户「${confirmDelete?.owner.name}（${confirmDelete?.owner.email}）」的任务「${confirmDelete?.title || confirmDelete?.id}」？已保存的产物文件仍会保留在资产库中。`}
        confirmLabel="确认删除"
        busy={deleteMutation.isPending}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) deleteMutation.mutate(confirmDelete.id);
        }}
      />
    </div>
  );
}
