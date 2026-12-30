import type {
  AdminOverviewSnapshot,
  AdminQuotaDefaultsSnapshot,
  AdminUserSnapshot,
  AdminUserSummary,
  QuotaOverrides,
  QuotaOverrideValue,
  UserRole,
} from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FolderOpen,
  Infinity as InfinityIcon,
  ListChecks,
  RotateCcw,
  Search,
  Shield,
  ShieldOff,
  SlidersHorizontal,
  User as UserIcon,
  X,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmModal, Empty, ErrorNotice, Loading, PageHeading } from "@/components/common.tsx";
import { Button } from "@/components/motion/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/motion/card";
import { Input } from "@/components/motion/input";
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
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const MAX_CUSTOM_ACTIVE_TASKS = 10_000;
const MAX_CUSTOM_ASSETS = 100_000_000;
const MAX_CUSTOM_STORAGE_BYTES = 1024 ** 5;
const MAX_CUSTOM_UPLOAD_BYTES = 1024 ** 4;

type QuotaKey = keyof QuotaOverrides;
type QuotaMode = "default" | "custom" | "unlimited";
type ByteUnit = "MB" | "GB";

type QuotaFieldDraft = {
  mode: QuotaMode;
  value: string;
  unit: ByteUnit;
};

type QuotaDraft = Record<QuotaKey, QuotaFieldDraft>;

type QuotaEditorTarget =
  | { kind: "defaults" }
  | {
      kind: "user";
      user: AdminUserSnapshot;
    };

function buildCountFieldDraft(value: QuotaOverrideValue, fallback: number | null): QuotaFieldDraft {
  if (value === null) {
    return { mode: "default", value: String(fallback ?? 1), unit: "MB" };
  }
  if (value === "unlimited") {
    return { mode: "unlimited", value: String(fallback ?? 1), unit: "MB" };
  }
  return { mode: "custom", value: String(value), unit: "MB" };
}

function buildByteFieldDraft(value: QuotaOverrideValue, fallback: number | null): QuotaFieldDraft {
  const numeric = typeof value === "number" ? value : (fallback ?? 100 * MIB);
  const useGb = numeric >= GIB && numeric % GIB === 0;
  const unit: ByteUnit = useGb ? "GB" : "MB";
  const display = useGb ? String(numeric / GIB) : String(Math.max(1, Math.round(numeric / MIB)));
  if (value === null) return { mode: "default", value: display, unit };
  if (value === "unlimited") return { mode: "unlimited", value: display, unit };
  return { mode: "custom", value: display, unit };
}

function draftFromOverrides(
  overrides: QuotaOverrides,
  fallback: {
    maxActiveTasks: number | null;
    maxAssets: number | null;
    maxStorageBytes: number | null;
    maxUploadBytes: number | null;
  },
): QuotaDraft {
  return {
    maxActiveTasks: buildCountFieldDraft(overrides.maxActiveTasks, fallback.maxActiveTasks),
    maxAssets: buildCountFieldDraft(overrides.maxAssets, fallback.maxAssets),
    maxStorageBytes: buildByteFieldDraft(overrides.maxStorageBytes, fallback.maxStorageBytes),
    maxUploadBytes: buildByteFieldDraft(overrides.maxUploadBytes, fallback.maxUploadBytes),
  };
}

function parseCountDraft(field: QuotaFieldDraft, label: string, max: number): QuotaOverrideValue {
  if (field.mode === "default") return null;
  if (field.mode === "unlimited") return "unlimited";
  const parsed = Number(field.value.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`${label}需填写 1 到 ${max} 之间的整数。`);
  }
  return parsed;
}

function parseByteDraft(
  field: QuotaFieldDraft,
  label: string,
  maxBytes: number,
): QuotaOverrideValue {
  if (field.mode === "default") return null;
  if (field.mode === "unlimited") return "unlimited";
  const parsed = Number(field.value.trim());
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${label}需填写大于 0 的整数（${field.unit}）。`);
  }
  const bytes = parsed * (field.unit === "GB" ? GIB : MIB);
  if (!Number.isSafeInteger(bytes) || bytes > maxBytes) {
    throw new Error(`${label}不能超过 ${formatBytes(maxBytes)}。`);
  }
  return bytes;
}

function draftToOverrides(draft: QuotaDraft): QuotaOverrides {
  return {
    maxActiveTasks: parseCountDraft(draft.maxActiveTasks, "活跃任务上限", MAX_CUSTOM_ACTIVE_TASKS),
    maxAssets: parseCountDraft(draft.maxAssets, "资产数量上限", MAX_CUSTOM_ASSETS),
    maxStorageBytes: parseByteDraft(
      draft.maxStorageBytes,
      "存储空间上限",
      MAX_CUSTOM_STORAGE_BYTES,
    ),
    maxUploadBytes: parseByteDraft(draft.maxUploadBytes, "单文件上传上限", MAX_CUSTOM_UPLOAD_BYTES),
  };
}

function hasAnyOverride(overrides: QuotaOverrides): boolean {
  return (
    overrides.maxActiveTasks !== null ||
    overrides.maxAssets !== null ||
    overrides.maxStorageBytes !== null ||
    overrides.maxUploadBytes !== null
  );
}

function isAllUnlimited(effective: AdminUserSnapshot["quotas"]["effective"]): boolean {
  return (
    effective.maxActiveTasks === null &&
    effective.maxAssets === null &&
    effective.maxStorageBytes === null &&
    effective.maxUploadBytes === null
  );
}

function QuotaValueText({ value, isBytes = false }: { value: number | null; isBytes?: boolean }) {
  if (value === null) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent">
        <InfinityIcon className="size-3" />
        无限
      </span>
    );
  }
  return <span>{isBytes ? formatQuotaBytes(value) : formatQuotaCount(value)}</span>;
}

function QuotaFieldRow({
  label,
  hint,
  fallbackText,
  defaultLabel,
  field,
  isBytes = false,
  onChange,
}: {
  label: string;
  hint: string;
  fallbackText: string;
  defaultLabel: string;
  field: QuotaFieldDraft;
  isBytes?: boolean;
  onChange: (next: QuotaFieldDraft) => void;
}) {
  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/25 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-foreground">{label}</div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {hint} · {defaultLabel}：{fallbackText}
          </div>
        </div>
        <div className="inline-flex rounded-lg border border-border bg-background p-0.5">
          {(
            [
              { id: "default", text: defaultLabel },
              { id: "custom", text: "自定义" },
              { id: "unlimited", text: "无限" },
            ] as const
          ).map((option) => {
            const active = field.mode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onChange({ ...field, mode: option.id })}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
                  active
                    ? option.id === "unlimited"
                      ? "bg-accent/15 text-accent"
                      : "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.text}
              </button>
            );
          })}
        </div>
      </div>

      {field.mode === "custom" && (
        <div className="flex items-center gap-2 pt-1">
          <div className="w-40">
            <Input
              type="number"
              min={1}
              step={1}
              value={field.value}
              onChange={(value) => onChange({ ...field, value })}
              placeholder={isBytes ? "输入容量整数" : "输入数量整数"}
            />
          </div>
          {isBytes && (
            <div className="inline-flex rounded-lg border border-border bg-background p-0.5">
              {(["MB", "GB"] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  onClick={() => onChange({ ...field, unit })}
                  className={cn(
                    "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                    field.unit === unit
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {unit}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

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
  const [quotaEditor, setQuotaEditor] = useState<QuotaEditorTarget | null>(null);
  const [quotaDraft, setQuotaDraft] = useState<QuotaDraft | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const overviewQuery = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: ({ signal }) => request<AdminOverviewSnapshot>("/api/v1/admin/overview", { signal }),
  });

  const defaultsQuery = useQuery({
    queryKey: ["admin", "quotas", "defaults"],
    queryFn: ({ signal }) =>
      request<AdminQuotaDefaultsSnapshot>("/api/v1/admin/quotas/defaults", { signal }),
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

  const saveDefaultsMutation = useMutation({
    mutationFn: (payload: QuotaOverrides) =>
      jsonRequest<AdminQuotaDefaultsSnapshot>("/api/v1/admin/quotas/defaults", payload, {}, "PUT"),
    onSuccess: async () => {
      setQuotaEditor(null);
      setQuotaDraft(null);
      setQuotaError(null);
      toast.success("已更新全局默认配额", "所有未单独配置覆盖值的账户将立即生效。");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "quotas", "defaults"] }),
        client.invalidateQueries({ queryKey: ["admin", "users"] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
    },
    onError: (err) => setQuotaError(message(err)),
  });

  const saveUserQuotaMutation = useMutation({
    mutationFn: ({ userId, payload }: { userId: string; payload: QuotaOverrides }) =>
      jsonRequest<{ userId: string; quotas: AdminUserSnapshot["quotas"] }>(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/quotas`,
        payload,
        {},
        "PUT",
      ),
    onSuccess: async (_, variables) => {
      const targetName =
        quotaEditor?.kind === "user" && quotaEditor.user.id === variables.userId
          ? quotaEditor.user.name
          : variables.userId;
      setQuotaEditor(null);
      setQuotaDraft(null);
      setQuotaError(null);
      toast.success("已更新用户配额", `${targetName} 的配额设置已即时生效。`);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "users"] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
    },
    onError: (err) => setQuotaError(message(err)),
  });

  const openDefaultsEditor = () => {
    const defaults = defaultsQuery.data;
    if (!defaults) return;
    setQuotaError(null);
    setQuotaDraft(draftFromOverrides(defaults.overrides, defaults.envDefaults));
    setQuotaEditor({ kind: "defaults" });
  };

  const openUserEditor = (u: AdminUserSnapshot) => {
    const fallback = defaultsQuery.data?.effective ?? u.quotas.effective;
    setQuotaError(null);
    setQuotaDraft(draftFromOverrides(u.quotas.overrides, fallback));
    setQuotaEditor({ kind: "user", user: u });
  };

  const savingQuota = saveDefaultsMutation.isPending || saveUserQuotaMutation.isPending;

  const setAllModes = (mode: QuotaMode) => {
    setQuotaDraft((prev) =>
      prev
        ? {
            maxActiveTasks: { ...prev.maxActiveTasks, mode },
            maxAssets: { ...prev.maxAssets, mode },
            maxStorageBytes: { ...prev.maxStorageBytes, mode },
            maxUploadBytes: { ...prev.maxUploadBytes, mode },
          }
        : prev,
    );
  };

  const handleSaveQuotas = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quotaEditor || !quotaDraft) return;
    let payload: QuotaOverrides;
    try {
      payload = draftToOverrides(quotaDraft);
    } catch (err) {
      setQuotaError(err instanceof Error ? err.message : "配额参数无效，请检查输入。");
      return;
    }
    setQuotaError(null);
    if (quotaEditor.kind === "defaults") {
      saveDefaultsMutation.mutate(payload);
    } else {
      saveUserQuotaMutation.mutate({ userId: quotaEditor.user.id, payload });
    }
  };

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const overview = overviewQuery.data;
  const defaults = defaultsQuery.data;

  const editorFallback =
    quotaEditor?.kind === "defaults"
      ? defaults?.envDefaults
      : (defaults?.effective ??
        (quotaEditor?.kind === "user" ? quotaEditor.user.quotas.effective : undefined));

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="ADMIN · USERS & QUOTAS"
        title="用户与配额"
        detail="查看所有注册账户的任务量、资产数量、存储占用与 API 密钥用量，统一管理全局默认与单用户配额（支持无限配额）以及管理员权限。"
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

      <Card size="compact" className="gap-3">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-0">
          <div>
            <CardTitle className="text-sm font-semibold text-foreground">全局默认配额</CardTitle>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              适用于所有未单独配置覆盖值的账户；单项设为「无限」后不再限制该维度。
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!defaults}
            onClick={openDefaultsEditor}
          >
            <SlidersHorizontal className="size-3.5" />
            编辑默认配额
          </Button>
        </CardHeader>
        <CardContent>
          {defaultsQuery.isPending ? (
            <div className="text-xs text-muted-foreground">正在加载默认配额…</div>
          ) : defaultsQuery.error ? (
            <ErrorNotice error={defaultsQuery.error} title="默认配额加载失败" />
          ) : defaults ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-border bg-muted/25 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">活跃任务 / 并发流</div>
                <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                  <QuotaValueText value={defaults.effective.maxActiveTasks} />
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">资产数量上限</div>
                <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                  <QuotaValueText value={defaults.effective.maxAssets} />
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">存储空间上限</div>
                <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                  <QuotaValueText value={defaults.effective.maxStorageBytes} isBytes />
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">单文件上传 / 产物上限</div>
                <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                  <QuotaValueText value={defaults.effective.maxUploadBytes} isBytes />
                </div>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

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
                    <th className="px-4 py-3">任务（活跃 / 上限）</th>
                    <th className="px-4 py-3">资产与存储（当前 / 上限）</th>
                    <th className="px-4 py-3">API 密钥</th>
                    <th className="px-4 py-3">注册时间</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const nextRole: UserRole = u.role === "admin" ? "user" : "admin";
                    const allUnlimited = isAllUnlimited(u.quotas.effective);
                    const hasCustom = hasAnyOverride(u.quotas.overrides);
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
                                {allUnlimited ? (
                                  <span className="inline-flex items-center gap-0.5 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                                    <InfinityIcon className="size-2.5" />
                                    全无限
                                  </span>
                                ) : hasCustom ? (
                                  <span className="rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                    自定义配额
                                  </span>
                                ) : (
                                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    系统默认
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
                          <div className="flex items-center gap-1">
                            <span
                              className={
                                u.stats.activeTasks > 0
                                  ? "font-semibold text-accent"
                                  : "text-foreground"
                              }
                            >
                              {u.stats.activeTasks}
                            </span>
                            <span className="text-muted-foreground">/</span>
                            <span className="text-muted-foreground">
                              {formatQuotaCount(u.quotas.effective.maxActiveTasks)}
                            </span>
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            累计 {u.stats.totalTasks} 个任务
                          </div>
                        </td>
                        <td className="px-4 py-3.5 tabular-nums">
                          <div className="font-medium text-foreground">
                            {formatBytes(u.stats.storageBytes)}{" "}
                            <span className="font-normal text-muted-foreground">
                              / {formatQuotaBytes(u.quotas.effective.maxStorageBytes)}
                            </span>
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {u.stats.assetCount} / {formatQuotaCount(u.quotas.effective.maxAssets)}{" "}
                            个文件 · 单文件 {formatQuotaBytes(u.quotas.effective.maxUploadBytes)}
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
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openUserEditor(u)}
                            >
                              <SlidersHorizontal className="size-3" />
                              配额
                            </Button>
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

      <MorphingModal
        viewId={quotaEditor && quotaDraft ? "quota-editor" : null}
        onClose={() => {
          if (!savingQuota) {
            setQuotaEditor(null);
            setQuotaDraft(null);
            setQuotaError(null);
          }
        }}
        placement="center"
        ariaLabel={quotaEditor?.kind === "defaults" ? "编辑全局默认配额" : "编辑用户配额"}
        className="max-w-xl"
      >
        {quotaEditor && quotaDraft && (
          <form data-view="quota-editor" onSubmit={handleSaveQuotas} className="space-y-4 p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-foreground">
                  {quotaEditor.kind === "defaults"
                    ? "编辑全局默认配额"
                    : `编辑用户配额 · ${quotaEditor.user.name}`}
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  {quotaEditor.kind === "defaults"
                    ? "覆盖服务端环境变量默认值，对所有未单独设置该项的用户生效。"
                    : `${quotaEditor.user.email} · 覆盖优先级高于全局默认配额，保存后立即生效。`}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={savingQuota}
                aria-label="关闭弹窗"
                onClick={() => {
                  setQuotaEditor(null);
                  setQuotaDraft(null);
                  setQuotaError(null);
                }}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={savingQuota}
                onClick={() => setAllModes("unlimited")}
              >
                <InfinityIcon className="size-3.5" />
                全部设为无限
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingQuota}
                onClick={() => setAllModes("default")}
              >
                <RotateCcw className="size-3.5" />
                {quotaEditor.kind === "defaults" ? "全部恢复环境变量默认" : "全部沿用全局默认"}
              </Button>
            </div>

            <div className="space-y-3">
              <QuotaFieldRow
                label="活跃任务与并发流上限"
                hint="同时限制排队/运行中任务及并发 SSE/WS 流会话数"
                fallbackText={formatQuotaCount(editorFallback?.maxActiveTasks ?? null)}
                defaultLabel={quotaEditor.kind === "defaults" ? "环境变量默认" : "沿用默认"}
                field={quotaDraft.maxActiveTasks}
                onChange={(next) =>
                  setQuotaDraft((prev) => (prev ? { ...prev, maxActiveTasks: next } : prev))
                }
              />
              <QuotaFieldRow
                label="资产数量上限"
                hint="账户内可保留的输入与输出文件总个数"
                fallbackText={formatQuotaCount(editorFallback?.maxAssets ?? null)}
                defaultLabel={quotaEditor.kind === "defaults" ? "环境变量默认" : "沿用默认"}
                field={quotaDraft.maxAssets}
                onChange={(next) =>
                  setQuotaDraft((prev) => (prev ? { ...prev, maxAssets: next } : prev))
                }
              />
              <QuotaFieldRow
                label="存储空间上限"
                hint="账户内文件总容量（MB / GB）"
                fallbackText={formatQuotaBytes(editorFallback?.maxStorageBytes ?? null)}
                defaultLabel={quotaEditor.kind === "defaults" ? "环境变量默认" : "沿用默认"}
                field={quotaDraft.maxStorageBytes}
                isBytes
                onChange={(next) =>
                  setQuotaDraft((prev) => (prev ? { ...prev, maxStorageBytes: next } : prev))
                }
              />
              <QuotaFieldRow
                label="单文件上传与产物上限"
                hint="单个上传文件或模型生成产物的最大体积（MB / GB）"
                fallbackText={formatQuotaBytes(editorFallback?.maxUploadBytes ?? null)}
                defaultLabel={quotaEditor.kind === "defaults" ? "环境变量默认" : "沿用默认"}
                field={quotaDraft.maxUploadBytes}
                isBytes
                onChange={(next) =>
                  setQuotaDraft((prev) => (prev ? { ...prev, maxUploadBytes: next } : prev))
                }
              />
            </div>

            {quotaError && <ErrorNotice error={new Error(quotaError)} title="无法保存配额" />}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingQuota}
                onClick={() => {
                  setQuotaEditor(null);
                  setQuotaDraft(null);
                  setQuotaError(null);
                }}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={savingQuota}>
                {savingQuota ? "保存中…" : "保存配额"}
              </Button>
            </div>
          </form>
        )}
      </MorphingModal>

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
