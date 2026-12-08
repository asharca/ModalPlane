import type {
  ManagedDeploymentSnapshot,
  ModelConnectionSnapshot,
  PublicAdapterDescriptor,
} from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Pencil, Plug, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import { useState } from "react";
import {
  ConfirmModal,
  Empty,
  ErrorNotice,
  Loading,
  LocalityBadge,
  PageHeading,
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
import { Checkbox } from "@/components/motion/checkbox";
import { Input } from "@/components/motion/input";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { Switch } from "@/components/motion/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { jsonRequest, message, request } from "@/lib/api.ts";
import { operationLabel } from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

type ConnectionFormState = {
  isNew: boolean;
  id: string;
  name: string;
  baseUrl: string;
  locality: "local" | "external";
  enabled: boolean;
  apiKey: string;
  clearApiKey: boolean;
};

type DeploymentFormState = {
  isNew: boolean;
  id: string;
  name: string;
  adapter: string;
  operation: string;
  model: string;
  revision: string;
  connectionId: string;
  enabled: boolean;
  inputsConfig: Record<string, { maxBytes?: number; maxChars?: number; maxItems?: number }>;
};

export function AdminModels() {
  const user = useUser();
  const client = useQueryClient();
  const toast = useToast();

  const [connForm, setConnForm] = useState<ConnectionFormState | null>(null);
  const [depForm, setDepForm] = useState<DeploymentFormState | null>(null);
  const [formError, setFormError] = useState<unknown>();
  const [deleteConn, setDeleteConn] = useState<ModelConnectionSnapshot | null>(null);
  const [deleteDep, setDeleteDep] = useState<ManagedDeploymentSnapshot | null>(null);

  const adaptersQuery = useQuery({
    queryKey: ["admin", "adapters"],
    enabled: user.role === "admin",
    queryFn: () => request<{ items: PublicAdapterDescriptor[] }>("/api/v1/admin/adapters"),
  });

  const connectionsQuery = useQuery({
    queryKey: ["admin", "connections"],
    enabled: user.role === "admin",
    queryFn: () => request<{ items: ModelConnectionSnapshot[] }>("/api/v1/admin/connections"),
  });

  const deploymentsQuery = useQuery({
    queryKey: ["admin", "deployments"],
    enabled: user.role === "admin",
    queryFn: () => request<{ items: ManagedDeploymentSnapshot[] }>("/api/v1/admin/deployments"),
  });

  const saveConn = useMutation({
    mutationFn: (data: ConnectionFormState) =>
      jsonRequest<ModelConnectionSnapshot>(
        `/api/v1/admin/connections/${encodeURIComponent(data.id)}`,
        {
          name: data.name,
          baseUrl: data.baseUrl,
          locality: data.locality,
          enabled: data.enabled,
          ...(data.apiKey ? { apiKey: data.apiKey } : {}),
          ...(data.clearApiKey ? { clearApiKey: true } : {}),
        },
        {},
        "PUT",
      ),
    onSuccess: async () => {
      setConnForm(null);
      setFormError(undefined);
      toast.success("连接已保存", "凭据已通过 AES-256-GCM 加密写入数据库");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "connections"] }),
        client.invalidateQueries({ queryKey: ["models"] }),
      ]);
    },
    onError: (err) => setFormError(err),
  });

  const testConn = useMutation({
    mutationFn: (id: string) =>
      jsonRequest<{ ok: boolean; status: number; latencyMs: number }>(
        `/api/v1/admin/connections/${encodeURIComponent(id)}/test`,
        {},
      ),
    onSuccess: (res) => {
      if (res.ok) toast.success("连接探测成功", `HTTP ${res.status} · 耗时 ${res.latencyMs} ms`);
      else toast.error("连接探测未通过", res.status ? `返回 HTTP ${res.status}` : "目标地址不可达");
    },
    onError: (err) => toast.error("探测失败", message(err)),
  });

  const removeConn = useMutation({
    mutationFn: (id: string) =>
      request(`/api/v1/admin/connections/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      setDeleteConn(null);
      toast.success("连接已删除");
      await client.invalidateQueries({ queryKey: ["admin", "connections"] });
    },
    onError: (err) => toast.error("删除失败", message(err)),
  });

  const saveDep = useMutation({
    mutationFn: (data: DeploymentFormState) =>
      jsonRequest<ManagedDeploymentSnapshot>(
        `/api/v1/admin/deployments/${encodeURIComponent(data.id)}`,
        {
          name: data.name,
          adapter: data.adapter,
          operation: data.operation || undefined,
          model: data.model,
          revision: data.revision || "default",
          connectionId: data.connectionId || null,
          inputsConfig: data.inputsConfig,
          enabled: data.enabled,
        },
        {},
        "PUT",
      ),
    onSuccess: async () => {
      setDepForm(null);
      setFormError(undefined);
      toast.success("模型部署已保存", "工作台与模型目录已即时生效");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "deployments"] }),
        client.invalidateQueries({ queryKey: ["models"] }),
      ]);
    },
    onError: (err) => setFormError(err),
  });

  const removeDep = useMutation({
    mutationFn: (id: string) =>
      request(`/api/v1/admin/deployments/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      setDeleteDep(null);
      toast.success("部署已删除");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "deployments"] }),
        client.invalidateQueries({ queryKey: ["models"] }),
      ]);
    },
    onError: (err) => toast.error("删除失败", message(err)),
  });

  if (user.role !== "admin") {
    return (
      <Card>
        <CardContent>
          <Empty
            title="需要管理员权限"
            detail="仅管理员账号可以查看或修改上游服务连接、加密密钥与模型部署目录。"
            action
          />
        </CardContent>
      </Card>
    );
  }

  if (adaptersQuery.isPending || connectionsQuery.isPending || deploymentsQuery.isPending) {
    return <Loading />;
  }

  const adapters = adaptersQuery.data?.items ?? [];
  const connections = connectionsQuery.data?.items ?? [];
  const deployments = deploymentsQuery.data?.items ?? [];
  const activeAdapter = depForm ? adapters.find((a) => a.id === depForm.adapter) : undefined;

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="ADMIN CONSOLE"
        title="模型连接与部署管理"
        detail="在线配置 OpenAI 兼容服务与 MinerU 服务连接，按适配器声明注册多模态模型部署，保存后立即生效。"
      />

      {(adaptersQuery.error || connectionsQuery.error || deploymentsQuery.error) && (
        <ErrorNotice
          error={adaptersQuery.error || connectionsQuery.error || deploymentsQuery.error}
        />
      )}

      <Tabs defaultValue="deployments" variant="underline">
        <TabsList>
          <TabsTrigger value="deployments">模型部署（{deployments.length}）</TabsTrigger>
          <TabsTrigger value="connections">服务连接（{connections.length}）</TabsTrigger>
        </TabsList>

        <TabsContent value="deployments" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              先创建服务连接，再将适配器与模型名绑定为可公开选择的部署。
            </p>
            <Button
              type="button"
              size="sm"
              disabled={!adapters.length}
              onClick={() => {
                const first = adapters[0];
                setFormError(undefined);
                setDepForm({
                  isNew: true,
                  id: "",
                  name: "",
                  adapter: first?.id ?? "",
                  operation: first?.operation ?? "",
                  model: "",
                  revision: "default",
                  connectionId: connections[0]?.id ?? "",
                  enabled: true,
                  inputsConfig: {},
                });
              }}
            >
              <Plus className="size-3.5" />
              新增部署
            </Button>
          </div>

          <Card className="gap-0 overflow-hidden py-0">
            <CardContent className="p-0">
              {!deployments.length ? (
                <Empty
                  title="暂无模型部署"
                  detail="点击右上角“新增部署”，即可把任意已接入适配器发布到工作台。"
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                        <th className="px-4 py-3">部署名称 / ID</th>
                        <th className="px-4 py-3">能力</th>
                        <th className="px-4 py-3">适配器 / 上游模型</th>
                        <th className="px-4 py-3">来源</th>
                        <th className="px-4 py-3">状态</th>
                        <th className="px-4 py-3 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {deployments.map((dep) => (
                        <tr key={dep.id} className="hover:bg-muted/30">
                          <td className="px-4 py-3">
                            <div className="font-medium text-foreground">{dep.name}</div>
                            <code className="text-[10px] text-muted-foreground">{dep.id}</code>
                          </td>
                          <td className="px-4 py-3">{operationLabel(dep.operation)}</td>
                          <td className="px-4 py-3">
                            <div className="text-foreground">{dep.model}</div>
                            <code className="text-[10px] text-muted-foreground">{dep.adapter}</code>
                          </td>
                          <td className="px-4 py-3">
                            {dep.source === "db" ? (
                              <span className="rounded bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                                数据库在线管理
                              </span>
                            ) : dep.source === "demo" ? (
                              <span className="rounded bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-500">
                                环境变量测试
                              </span>
                            ) : (
                              <span className="rounded bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                配置文件只读
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {dep.enabled ? (
                              <span className="text-emerald-500">已启用</span>
                            ) : (
                              <span className="text-muted-foreground">已停用</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {dep.source === "db" && (
                              <div className="flex justify-end gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`编辑 ${dep.name}`}
                                  onClick={() => {
                                    setFormError(undefined);
                                    setDepForm({
                                      isNew: false,
                                      id: dep.id,
                                      name: dep.name,
                                      adapter: dep.adapter,
                                      operation: dep.operation,
                                      model: dep.model,
                                      revision: dep.revision,
                                      connectionId: dep.connectionId ?? "",
                                      enabled: dep.enabled,
                                      inputsConfig:
                                        (dep.inputsConfig as DeploymentFormState["inputsConfig"]) ??
                                        {},
                                    });
                                  }}
                                >
                                  <Pencil className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`删除 ${dep.name}`}
                                  onClick={() => setDeleteDep(dep)}
                                >
                                  <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                                </Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="connections" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              API 密钥使用服务端 AES-256-GCM 加密保存，保存后不再向前端回显原文。
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setFormError(undefined);
                setConnForm({
                  isNew: true,
                  id: "",
                  name: "",
                  baseUrl: "",
                  locality: "local",
                  enabled: true,
                  apiKey: "",
                  clearApiKey: false,
                });
              }}
            >
              <Plus className="size-3.5" />
              新增连接
            </Button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {connections.map((conn) => (
              <Card key={conn.id} size="compact" className="gap-0 py-0">
                <CardHeader className="flex flex-row items-start justify-between gap-2 py-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Plug className="size-4 text-accent" />
                      <CardTitle className="truncate text-sm">{conn.name}</CardTitle>
                    </div>
                    <code className="mt-1 block truncate text-[11px] text-muted-foreground">
                      {conn.baseUrl}
                    </code>
                  </div>
                  <LocalityBadge locality={conn.locality} />
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-3 text-xs">
                  <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                    <span>{conn.apiKeyConfigured ? "密钥已配置" : "无密钥"}</span>
                    <span>·</span>
                    <span className={conn.enabled ? "text-emerald-500" : ""}>
                      {conn.enabled ? "已启用" : "已停用"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={testConn.isPending}
                      onClick={() => testConn.mutate(conn.id)}
                    >
                      <Activity className="size-3.5" />
                      测试
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`编辑 ${conn.name}`}
                      onClick={() => {
                        setFormError(undefined);
                        setConnForm({
                          isNew: false,
                          id: conn.id,
                          name: conn.name,
                          baseUrl: conn.baseUrl,
                          locality: conn.locality,
                          enabled: conn.enabled,
                          apiKey: "",
                          clearApiKey: false,
                        });
                      }}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`删除 ${conn.name}`}
                      onClick={() => setDeleteConn(conn)}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
            {!connections.length && (
              <Card className="md:col-span-2">
                <CardContent>
                  <Empty
                    title="还没有在线服务连接"
                    detail="点击右上角“新增连接”配置 OpenAI 兼容地址或 MinerU 服务地址。"
                  />
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>
      </Tabs>

      <MorphingModal
        viewId={connForm ? "conn-editor" : null}
        onClose={() => (!saveConn.isPending ? setConnForm(null) : undefined)}
        placement="center"
        ariaLabel="配置服务连接"
        className="max-w-lg"
      >
        {connForm && (
          <form
            data-view="conn-editor"
            onSubmit={(e) => {
              e.preventDefault();
              setFormError(undefined);
              saveConn.mutate(connForm);
            }}
            className="space-y-4 p-6"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-foreground">
                {connForm.isNew ? "新增服务连接" : `编辑连接 · ${connForm.id}`}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭弹窗"
                onClick={() => setConnForm(null)}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="连接 ID（小写字母与短横线）"
                required
                disabled={!connForm.isNew || saveConn.isPending}
                value={connForm.id}
                placeholder="例如 openai-main"
                onChange={(v) => setConnForm({ ...connForm, id: v })}
              />
              <Input
                label="显示名称"
                required
                disabled={saveConn.isPending}
                value={connForm.name}
                placeholder="例如 本地 vLLM 服务"
                onChange={(v) => setConnForm({ ...connForm, name: v })}
              />
            </div>

            <Input
              label="API 基础地址（Base URL）"
              type="url"
              required
              disabled={saveConn.isPending}
              value={connForm.baseUrl}
              placeholder="http://127.0.0.1:8000/v1 或 https://api.example.com/v1"
              onChange={(v) => setConnForm({ ...connForm, baseUrl: v })}
            />

            <div className="flex flex-col gap-1.5">
              <span className="block text-xs font-medium text-foreground">
                服务位置（外部云端强制 HTTPS）
              </span>
              <AnimatedSelect
                value={connForm.locality}
                disabled={saveConn.isPending}
                onValueChange={(v) =>
                  setConnForm({ ...connForm, locality: v as "local" | "external" })
                }
                className="block w-full"
              >
                <AnimatedSelectTrigger className="w-full">
                  <AnimatedSelectValue />
                </AnimatedSelectTrigger>
                <AnimatedSelectContent>
                  <AnimatedSelectItem value="local" label="本地 / 内网服务（支持 HTTP）" />
                  <AnimatedSelectItem value="external" label="外部云端服务（强制 HTTPS）" />
                </AnimatedSelectContent>
              </AnimatedSelect>
            </div>

            <Input
              label="API 密钥（只写加密，留空保留原值）"
              type="password"
              autoComplete="new-password"
              disabled={saveConn.isPending || connForm.clearApiKey}
              value={connForm.apiKey}
              placeholder={connForm.isNew ? "可选" : "留空则保留当前已存储密钥"}
              onChange={(v) => setConnForm({ ...connForm, apiKey: v })}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <Switch
                checked={connForm.enabled}
                disabled={saveConn.isPending}
                label="启用此连接"
                onCheckedChange={(checked) => setConnForm({ ...connForm, enabled: checked })}
              />
              {!connForm.isNew && (
                <Checkbox
                  checked={connForm.clearApiKey}
                  disabled={saveConn.isPending}
                  label="清除已存密钥"
                  onCheckedChange={(checked) =>
                    setConnForm({
                      ...connForm,
                      clearApiKey: checked,
                      apiKey: "",
                    })
                  }
                />
              )}
            </div>

            {!!formError && <ErrorNotice error={formError} />}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saveConn.isPending}
                onClick={() => setConnForm(null)}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={saveConn.isPending}>
                {saveConn.isPending ? "保存中…" : "保存连接"}
              </Button>
            </div>
          </form>
        )}
      </MorphingModal>

      <MorphingModal
        viewId={depForm ? "dep-editor" : null}
        onClose={() => (!saveDep.isPending ? setDepForm(null) : undefined)}
        placement="center"
        ariaLabel="配置模型部署"
        className="max-w-xl"
      >
        {depForm && (
          <form
            data-view="dep-editor"
            onSubmit={(e) => {
              e.preventDefault();
              setFormError(undefined);
              saveDep.mutate(depForm);
            }}
            className="max-h-[85dvh] space-y-4 overflow-y-auto p-6"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-foreground">
                {depForm.isNew ? "新增模型部署" : `编辑部署 · ${depForm.id}`}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭弹窗"
                onClick={() => setDepForm(null)}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="部署 ID（小写字母与短横线）"
                required
                disabled={!depForm.isNew || saveDep.isPending}
                value={depForm.id}
                placeholder="例如 vl-qwen"
                onChange={(v) => setDepForm({ ...depForm, id: v })}
              />
              <Input
                label="展示名称"
                required
                disabled={saveDep.isPending}
                value={depForm.name}
                placeholder="例如 多模态视觉理解"
                onChange={(v) => setDepForm({ ...depForm, name: v })}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="block text-xs font-medium text-foreground">适配器协议</span>
              <AnimatedSelect
                value={depForm.adapter}
                disabled={saveDep.isPending}
                onValueChange={(nextAdapter) => {
                  const found = adapters.find((a) => a.id === nextAdapter);
                  setDepForm({
                    ...depForm,
                    adapter: nextAdapter,
                    operation: found?.operation ?? depForm.operation,
                    inputsConfig: {},
                  });
                }}
                className="block w-full"
              >
                <AnimatedSelectTrigger className="w-full">
                  <AnimatedSelectValue />
                </AnimatedSelectTrigger>
                <AnimatedSelectContent>
                  {adapters.map((a) => (
                    <AnimatedSelectItem
                      key={a.id}
                      value={a.id}
                      label={`${operationLabel(a.operation)} (${a.id})`}
                      description={`输出: ${a.outputs.join(", ")}`}
                    />
                  ))}
                </AnimatedSelectContent>
              </AnimatedSelect>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="上游模型名（model）"
                required
                disabled={saveDep.isPending}
                value={depForm.model}
                placeholder="如 qwen4 / hybrid-engine"
                onChange={(v) => setDepForm({ ...depForm, model: v })}
              />
              <Input
                label="版本标签（revision）"
                required
                disabled={saveDep.isPending}
                value={depForm.revision}
                onChange={(v) => setDepForm({ ...depForm, revision: v })}
              />
            </div>

            {activeAdapter?.requiresConnection && (
              <div className="flex flex-col gap-1.5">
                <span className="block text-xs font-medium text-foreground">绑定服务连接</span>
                {!connections.length ? (
                  <p className="flex items-center gap-1.5 text-xs text-amber-500">
                    <ShieldAlert className="size-3.5" />
                    请先在“服务连接”页签创建一个连接。
                  </p>
                ) : (
                  <AnimatedSelect
                    value={depForm.connectionId}
                    disabled={saveDep.isPending}
                    onValueChange={(v) => setDepForm({ ...depForm, connectionId: v })}
                    className="block w-full"
                  >
                    <AnimatedSelectTrigger className="w-full">
                      <AnimatedSelectValue placeholder="选择一个服务连接" />
                    </AnimatedSelectTrigger>
                    <AnimatedSelectContent>
                      {connections.map((c) => (
                        <AnimatedSelectItem
                          key={c.id}
                          value={c.id}
                          label={c.name}
                          description={c.baseUrl}
                        />
                      ))}
                    </AnimatedSelectContent>
                  </AnimatedSelect>
                )}
              </div>
            )}

            {activeAdapter && activeAdapter.inputs.length > 0 && (
              <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
                <div className="text-[11px] font-medium text-muted-foreground">
                  输入槽限制收窄（留空使用适配器默认上限）
                </div>
                {activeAdapter.inputs.map((slot) => (
                  <div key={slot.name} className="grid items-center gap-2 sm:grid-cols-2">
                    <span className="text-xs text-foreground">
                      {slot.label}（{slot.name}）
                    </span>
                    {slot.type === "text" ? (
                      <Input
                        type="number"
                        min={1}
                        max={slot.maxChars}
                        placeholder={`默认 ≤ ${slot.maxChars}`}
                        value={
                          depForm.inputsConfig[slot.name]?.maxChars !== undefined
                            ? String(depForm.inputsConfig[slot.name]?.maxChars)
                            : ""
                        }
                        onChange={(v) =>
                          setDepForm({
                            ...depForm,
                            inputsConfig: {
                              ...depForm.inputsConfig,
                              [slot.name]: v ? { maxChars: Number(v) } : {},
                            },
                          })
                        }
                      />
                    ) : (
                      <Input
                        type="number"
                        min={1}
                        max={slot.maxBytes}
                        placeholder={`字节上限 ≤ ${slot.maxBytes}`}
                        value={
                          depForm.inputsConfig[slot.name]?.maxBytes !== undefined
                            ? String(depForm.inputsConfig[slot.name]?.maxBytes)
                            : ""
                        }
                        onChange={(v) =>
                          setDepForm({
                            ...depForm,
                            inputsConfig: {
                              ...depForm.inputsConfig,
                              [slot.name]: v ? { maxBytes: Number(v) } : {},
                            },
                          })
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
            )}

            <Switch
              checked={depForm.enabled}
              disabled={saveDep.isPending}
              label="启用并发布到模型目录"
              onCheckedChange={(checked) => setDepForm({ ...depForm, enabled: checked })}
            />

            {!!formError && <ErrorNotice error={formError} />}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saveDep.isPending}
                onClick={() => setDepForm(null)}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={saveDep.isPending}>
                {saveDep.isPending ? "保存中…" : "保存部署"}
              </Button>
            </div>
          </form>
        )}
      </MorphingModal>

      <ConfirmModal
        open={Boolean(deleteConn)}
        title="删除服务连接"
        description={`确定删除连接「${deleteConn?.name}」及其加密凭据？`}
        confirmLabel="确认删除"
        busy={removeConn.isPending}
        onClose={() => setDeleteConn(null)}
        onConfirm={() => {
          if (deleteConn) removeConn.mutate(deleteConn.id);
        }}
      />

      <ConfirmModal
        open={Boolean(deleteDep)}
        title="删除模型部署"
        description={`确定从目录移除部署「${deleteDep?.name}」？历史任务仍保留各自的部署快照。`}
        confirmLabel="确认删除"
        busy={removeDep.isPending}
        onClose={() => setDeleteDep(null)}
        onConfirm={() => {
          if (deleteDep) removeDep.mutate(deleteDep.id);
        }}
      />
    </div>
  );
}
