import { isTerminal } from "@modalplane/core/policy";
import type { TaskSnapshot, TaskStatus } from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Plus, Search, Trash2, XCircle } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ConfirmModal,
  Empty,
  ErrorNotice,
  Loading,
  ModalityFlowBadge,
  PageHeading,
  RouterButtonLink,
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
import { Card, CardContent } from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { Pagination } from "@/components/motion/pagination";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { formatTime, request } from "@/lib/api.ts";
import { knownOperations, operationMeta } from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

const PAGE_SIZE = 20;

export function Tasks() {
  const user = useUser();
  const client = useQueryClient();
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<"all" | TaskStatus>("all");
  const [operationFilter, setOperationFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<TaskSnapshot | null>(null);

  const offset = (page - 1) * PAGE_SIZE;
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (statusFilter !== "all") params.set("status", statusFilter);
  if (operationFilter !== "all") params.set("operation", operationFilter);
  if (search.trim()) params.set("q", search.trim());

  const query = useQuery({
    queryKey: ["tasks", user.id, page, statusFilter, operationFilter, search],
    queryFn: ({ signal }) =>
      request<{ items: TaskSnapshot[]; total: number }>(`/api/v1/tasks?${params.toString()}`, {
        signal,
      }),
    refetchInterval: (q) =>
      q.state.data?.items.some((task) => !isTerminal(task.status)) ? 3000 : false,
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) =>
      request<TaskSnapshot>(`/api/v1/tasks/${id}/cancel`, { method: "POST" }),
    onSuccess: async () => {
      toast.info("已提交取消请求");
      await client.invalidateQueries({ queryKey: ["tasks", user.id] });
    },
    onError: (err) => toast.error("取消失败", String(err)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => request(`/api/v1/tasks/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setConfirmDelete(null);
      toast.success("已删除任务记录");
      await client.invalidateQueries({ queryKey: ["tasks", user.id] });
    },
    onError: (err) => toast.error("删除失败", String(err)),
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="EXECUTION HISTORY"
        title="任务中心"
        detail="查看所有多模态任务的实时状态、输入来源、事件时间线与生成产物。"
      >
        <RouterButtonLink to="/workspace">
          <Plus className="size-3.5" />
          新建任务
        </RouterButtonLink>
      </PageHeading>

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
          <div className="w-52">
            <Input
              leftIcon={<Search className="size-3.5" />}
              placeholder="搜索任务标题…"
              value={search}
              onChange={(value) => {
                setSearch(value);
                setPage(1);
              }}
            />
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

      <Card className="mp-surface-elevated gap-0 overflow-hidden py-0">
        <CardContent className="p-0">
          {query.isPending ? (
            <Loading />
          ) : query.error ? (
            <div className="p-5">
              <ErrorNotice error={query.error} />
            </div>
          ) : !items.length ? (
            <Empty
              title="没有匹配的任务"
              detail="从工作台选择一个已配置的模型开始执行，或调整当前筛选条件。"
              action
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3">任务</th>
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
                            to={`/tasks/${task.id}`}
                            className="block max-w-xs truncate font-medium text-foreground hover:text-primary"
                          >
                            {task.title || meta.label}
                          </Link>
                          <code className="text-[10px] text-muted-foreground">
                            {task.id.slice(0, 8)}
                          </code>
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
                                aria-label="取消任务"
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
                              to={`/tasks/${task.id}`}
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
            共 {total} 条记录 · 第 {page} / {totalPages} 页
          </span>
          <Pagination
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            aria-label="任务分页"
          />
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="删除任务记录"
        description={`确定删除任务「${confirmDelete?.title || confirmDelete?.id.slice(0, 8)}」？该操作不会删除资产库中已生成的产出文件。`}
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
