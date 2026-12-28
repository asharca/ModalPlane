import type {
  DiscoveredDeploymentCandidate,
  ManagedDeploymentSnapshot,
  ModelConnectionSnapshot,
  OAuthImportSessionSnapshot,
  PublicAdapterDescriptor,
} from "@modalplane/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ExternalLink,
  Link2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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

type CandidateDraft = DiscoveredDeploymentCandidate & {
  selected: boolean;
  idDraft: string;
  nameDraft: string;
};

type WizardStage = "connect" | "groups" | "models";

const PROTOCOL_BADGE_LABELS: Record<"openai" | "anthropic" | "gemini", string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

// Guards OAuth code exchange against React StrictMode double-invocation so codes are never replayed.
const consumedOAuthCodes = new Set<string>();

function toCandidateDrafts(items: DiscoveredDeploymentCandidate[]): CandidateDraft[] {
  return items.map((item) => ({
    ...item,
    selected: item.recommended,
    idDraft: item.suggestedId,
    nameDraft: item.suggestedName,
  }));
}

export function AdminModels() {
  const user = useUser();
  const client = useQueryClient();
  const toast = useToast();

  const [connForm, setConnForm] = useState<ConnectionFormState | null>(null);
  const [depForm, setDepForm] = useState<DeploymentFormState | null>(null);
  const [formError, setFormError] = useState<unknown>();
  const [deleteConn, setDeleteConn] = useState<ModelConnectionSnapshot | null>(null);
  const [deleteDep, setDeleteDep] = useState<ManagedDeploymentSnapshot | null>(null);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStage, setWizardStage] = useState<WizardStage>("connect");
  const [wizardError, setWizardError] = useState<unknown>();
  const [oauthForm, setOauthForm] = useState({
    gatewayUrl: "https://model.rhdata.cn",
    inferenceUrl: "",
    locality: "local" as "local" | "external",
  });
  const [oauthSession, setOauthSession] = useState<OAuthImportSessionSnapshot | null>(null);
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>([]);
  const [provisioning, setProvisioning] = useState(false);
  const [candidateItems, setCandidateItems] = useState<CandidateDraft[]>([]);
  const [candidateFilter, setCandidateFilter] = useState("");
  const [syncSourceLabel, setSyncSourceLabel] = useState("");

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

  const startOAuth = useMutation({
    mutationFn: () =>
      jsonRequest<{ authorizeUrl: string }>("/api/v1/admin/oauth-import/start", {
        gatewayUrl: oauthForm.gatewayUrl.trim(),
        locality: oauthForm.locality,
        ...(oauthForm.locality === "local" && oauthForm.inferenceUrl.trim()
          ? { inferenceUrl: oauthForm.inferenceUrl.trim() }
          : {}),
      }),
    onSuccess: (res) => {
      window.location.assign(res.authorizeUrl);
    },
    onError: (err) => setWizardError(err),
  });

  const exchangeOAuth = useMutation({
    mutationFn: (payload: { code: string; state: string }) =>
      jsonRequest<OAuthImportSessionSnapshot>("/api/v1/admin/oauth-import/exchange", payload),
    onSuccess: (session) => {
      setWizardError(undefined);
      setOauthSession(session);
      setSelectedGroupIds((session.groups ?? []).map((g) => g.id));
      setWizardStage("groups");
      setWizardOpen(true);
      toast.success("平台授权成功", `已读取 ${session.groups?.length ?? 0} 个可用分组`);
    },
    onError: (err) => {
      setWizardError(err);
      setWizardStage("connect");
      setWizardOpen(true);
      toast.error("授权失败", message(err));
    },
  });

  const checkOAuthSession = useMutation({
    mutationFn: () => request<OAuthImportSessionSnapshot>("/api/v1/admin/oauth-import/session"),
    onSuccess: (session) => {
      if (session.connected) {
        setOauthSession(session);
        setSelectedGroupIds((session.groups ?? []).map((g) => g.id));
        setWizardStage("groups");
      } else {
        setOauthSession(null);
        setWizardStage("connect");
      }
    },
    onError: () => {
      setOauthSession(null);
      setWizardStage("connect");
    },
  });

  const disconnectOAuth = useMutation({
    mutationFn: () =>
      jsonRequest<{ disconnected: boolean }>("/api/v1/admin/oauth-import/disconnect", {}),
    onSuccess: () => {
      setOauthSession(null);
      setSelectedGroupIds([]);
      setWizardError(undefined);
      setWizardStage("connect");
      toast.success("已断开平台授权");
    },
    onError: (err) => setWizardError(err),
  });

  const discoverConn = useMutation({
    mutationFn: (id: string) =>
      jsonRequest<{
        connection: ModelConnectionSnapshot;
        models: DiscoveredDeploymentCandidate[];
      }>(`/api/v1/admin/connections/${encodeURIComponent(id)}/discover`, {}),
    onSuccess: (res) => {
      setWizardError(undefined);
      setSyncSourceLabel(res.connection.name);
      setCandidateFilter("");
      setCandidateItems(toCandidateDrafts(res.models));
      setWizardStage("models");
      setWizardOpen(true);
      if (!res.models.length) {
        toast.info("未发现可导入的模型", "请确认上游 /models 接口返回了模型列表。");
      }
    },
    onError: (err) => toast.error("同步模型失败", message(err)),
  });

  const batchImport = useMutation({
    mutationFn: (items: CandidateDraft[]) =>
      jsonRequest<{ items: ManagedDeploymentSnapshot[] }>("/api/v1/admin/deployments/batch", {
        items: items.map((item) => ({
          id: item.idDraft.trim(),
          name: item.nameDraft.trim(),
          adapter: item.adapter,
          operation: item.operation,
          model: item.model,
          revision: "default",
          connectionId: item.connectionId,
          inputsConfig: {},
          enabled: true,
        })),
      }),
    onSuccess: async (res) => {
      setWizardOpen(false);
      setWizardError(undefined);
      setCandidateItems([]);
      toast.success("批量导入完成", `已写入 ${res.items.length} 个模型部署并即时生效`);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin", "connections"] }),
        client.invalidateQueries({ queryKey: ["admin", "deployments"] }),
        client.invalidateQueries({ queryKey: ["models"] }),
      ]);
    },
    onError: (err) => setWizardError(err),
  });

  useEffect(() => {
    if (user.role !== "admin") return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const oauthErr = params.get("error");
    if (!oauthErr && !(code && state)) return;

    const cleanUrl = `${window.location.pathname}${window.location.hash}`;
    window.history.replaceState(null, "", cleanUrl);

    if (oauthErr) {
      const desc = params.get("error_description") ?? oauthErr;
      setWizardError(new Error(`平台拒绝或取消了授权：${desc}`));
      setWizardStage("connect");
      setWizardOpen(true);
      return;
    }
    if (code && state) {
      const dedupeKey = `${state}:${code}`;
      if (consumedOAuthCodes.has(dedupeKey)) return;
      consumedOAuthCodes.add(dedupeKey);
      setWizardError(undefined);
      setWizardStage("connect");
      setWizardOpen(true);
      exchangeOAuth.mutate({ code, state });
    }
  }, [exchangeOAuth.mutate, user.role]);

  const handleProvisionGroups = async () => {
    if (!selectedGroupIds.length) return;
    setWizardError(undefined);
    setProvisioning(true);
    try {
      const allModels: DiscoveredDeploymentCandidate[] = [];
      const provisionedLabels: string[] = [];
      const groupsById = new Map((oauthSession?.groups ?? []).map((g) => [g.id, g]));
      for (const groupId of selectedGroupIds) {
        const res = await jsonRequest<{
          connections: ModelConnectionSnapshot[];
          models: DiscoveredDeploymentCandidate[];
        }>("/api/v1/admin/oauth-import/provision-group", { groupId });
        const grp = groupsById.get(groupId);
        if (grp) provisionedLabels.push(grp.name);
        allModels.push(...res.models);
      }
      await client.invalidateQueries({ queryKey: ["admin", "connections"] });
      setSyncSourceLabel(provisionedLabels.join("、"));
      setCandidateFilter("");
      setCandidateItems(toCandidateDrafts(allModels));
      setWizardStage("models");
      toast.success("已签发加密连接", `已拉取 ${allModels.length} 项候选能力，请确认后批量导入`);
    } catch (err) {
      setWizardError(err);
    } finally {
      setProvisioning(false);
    }
  };

  const openOAuthWizard = () => {
    setWizardError(undefined);
    setWizardOpen(true);
    if (oauthSession?.connected) {
      setWizardStage("groups");
      return;
    }
    setWizardStage("connect");
    checkOAuthSession.mutate();
  };

  const filteredCandidates = useMemo(() => {
    const q = candidateFilter.trim().toLowerCase();
    if (!q) return candidateItems;
    return candidateItems.filter(
      (item) =>
        item.model.toLowerCase().includes(q) ||
        item.displayName.toLowerCase().includes(q) ||
        item.nameDraft.toLowerCase().includes(q) ||
        item.adapter.toLowerCase().includes(q) ||
        operationLabel(item.operation).toLowerCase().includes(q),
    );
  }, [candidateFilter, candidateItems]);

  const groupedCandidates = useMemo(() => {
    const map = new Map<string, CandidateDraft[]>();
    for (const item of filteredCandidates) {
      const key = `${item.connectionId}::${item.model}`;
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return [...map.entries()];
  }, [filteredCandidates]);

  const selectedCandidates = useMemo(
    () => candidateItems.filter((item) => item.selected),
    [candidateItems],
  );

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
        detail="在线配置 OpenAI 兼容、Anthropic、Gemini 与 MinerU 服务连接，支持通过平台 OAuth 授权一键导入模型。"
      >
        <Button type="button" size="sm" onClick={openOAuthWizard}>
          <Link2 className="size-3.5" />
          通过平台授权接入
        </Button>
      </PageHeading>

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
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={openOAuthWizard}>
                <Link2 className="size-3.5" />
                通过平台授权接入
              </Button>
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
                      disabled={discoverConn.isPending}
                      onClick={() => discoverConn.mutate(conn.id)}
                    >
                      <RefreshCw className="size-3.5" />
                      同步模型
                    </Button>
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

      <MorphingModal
        viewId={wizardOpen ? "oauth-wizard" : null}
        onClose={() =>
          !startOAuth.isPending &&
          !exchangeOAuth.isPending &&
          !provisioning &&
          !batchImport.isPending
            ? setWizardOpen(false)
            : undefined
        }
        placement="center"
        ariaLabel="平台授权与模型导入"
        className={wizardStage === "models" ? "max-w-3xl" : "max-w-xl"}
      >
        {wizardOpen && (
          <div data-view="oauth-wizard" className="flex max-h-[86dvh] flex-col p-6">
            <div className="flex items-start justify-between gap-3 pb-4">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  {wizardStage === "connect"
                    ? "通过平台授权接入"
                    : wizardStage === "groups"
                      ? "选择平台分组并签发连接"
                      : `批量导入模型部署${syncSourceLabel ? ` · ${syncSourceLabel}` : ""}`}
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  {wizardStage === "connect"
                    ? "通过 OAuth 2.1（PKCE）登录上游模型网关，自动创建加密连接并发现全部模型能力。"
                    : wizardStage === "groups"
                      ? `已授权 ${oauthSession?.gatewayOrigin ?? ""}，勾选需要接入全平台的分组。`
                      : "按需勾选模型能力，可编辑展示名称与部署 ID，导入后工作台立即生效。"}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭弹窗"
                disabled={
                  startOAuth.isPending ||
                  exchangeOAuth.isPending ||
                  provisioning ||
                  batchImport.isPending
                }
                onClick={() => setWizardOpen(false)}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
              {wizardStage === "connect" && (
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setWizardError(undefined);
                    startOAuth.mutate();
                  }}
                >
                  {exchangeOAuth.isPending || checkOAuthSession.isPending ? (
                    <Loading
                      label={
                        exchangeOAuth.isPending
                          ? "正在交换授权令牌并读取分组…"
                          : "正在检查现有授权会话…"
                      }
                    />
                  ) : (
                    <>
                      <Input
                        label="平台地址（Gateway Origin）"
                        type="url"
                        required
                        value={oauthForm.gatewayUrl}
                        placeholder="https://model.rhdata.cn"
                        onChange={(v) => setOauthForm({ ...oauthForm, gatewayUrl: v })}
                      />
                      <div className="flex flex-col gap-1.5">
                        <span className="block text-xs font-medium text-foreground">
                          服务位置（外部云端强制 HTTPS）
                        </span>
                        <AnimatedSelect
                          value={oauthForm.locality}
                          onValueChange={(v) =>
                            setOauthForm({
                              ...oauthForm,
                              locality: v as "local" | "external",
                            })
                          }
                          className="block w-full"
                        >
                          <AnimatedSelectTrigger className="w-full">
                            <AnimatedSelectValue />
                          </AnimatedSelectTrigger>
                          <AnimatedSelectContent>
                            <AnimatedSelectItem
                              value="local"
                              label="本地 / 内网部署（支持内网地址覆盖）"
                            />
                            <AnimatedSelectItem
                              value="external"
                              label="外部云端服务（强制 HTTPS）"
                            />
                          </AnimatedSelectContent>
                        </AnimatedSelect>
                      </div>
                      {oauthForm.locality === "local" && (
                        <Input
                          label="服务端内网推理地址覆盖（可选）"
                          type="url"
                          value={oauthForm.inferenceUrl}
                          placeholder="留空默认使用平台地址，例如 http://host.docker.internal:8080"
                          onChange={(v) => setOauthForm({ ...oauthForm, inferenceUrl: v })}
                        />
                      )}
                      <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs leading-5 text-muted-foreground">
                        跳转至平台授权页后，保持「个人范围」即可，并请务必勾选
                        <strong className="mx-1 text-foreground">「读写」</strong>
                        权限，以便 ModalPlane 自动签发分组专用 API 密钥（密钥仅在服务端 AES-256-GCM
                        加密存储，不回传浏览器）。
                      </div>
                      {!!wizardError && <ErrorNotice error={wizardError} />}
                      <div className="flex justify-end gap-2 pt-1">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setWizardOpen(false)}
                        >
                          取消
                        </Button>
                        <Button type="submit" size="sm" disabled={startOAuth.isPending}>
                          <ExternalLink className="size-3.5" />
                          {startOAuth.isPending ? "正在发起授权…" : "前往平台授权"}
                        </Button>
                      </div>
                    </>
                  )}
                </form>
              )}

              {wizardStage === "groups" && (
                <div className="space-y-4">
                  {oauthSession?.canCreateApiKey === false && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-600 dark:text-amber-300">
                      <span className="flex items-center gap-1.5">
                        <ShieldAlert className="size-4 shrink-0" />
                        当前授权为只读权限，无法自动创建 API 密钥，请重新授权并勾选「读写」。
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setWizardError(undefined);
                          setWizardStage("connect");
                        }}
                      >
                        重新授权
                      </Button>
                    </div>
                  )}

                  {!oauthSession?.groups?.length ? (
                    <Empty
                      title="暂无可用分组"
                      detail="上游平台未返回当前账户可访问的分组，请检查平台账户权限或重新授权。"
                    />
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(oauthSession?.groups ?? []).map((group) => {
                        const checked = selectedGroupIds.includes(group.id);
                        return (
                          <div
                            key={group.id}
                            className={`rounded-xl border p-3 transition-colors ${
                              checked
                                ? "border-primary bg-primary/5"
                                : "border-border bg-card hover:bg-muted/30"
                            }`}
                          >
                            <div className="flex items-start gap-2.5">
                              <Checkbox
                                checked={checked}
                                disabled={provisioning}
                                onCheckedChange={(next) =>
                                  setSelectedGroupIds((prev) =>
                                    next
                                      ? [...new Set([...prev, group.id])]
                                      : prev.filter((id) => id !== group.id),
                                  )
                                }
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-medium text-foreground">
                                  {group.name}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono uppercase">
                                    {group.platform}
                                  </span>
                                  <span>ID: {group.id}</span>
                                  {group.rateMultiplier !== undefined && (
                                    <span>· {group.rateMultiplier}x</span>
                                  )}
                                  {group.status !== "active" && (
                                    <span className="text-amber-500">· {group.status}</span>
                                  )}
                                </div>
                                {group.description && (
                                  <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground">
                                    {group.description}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {!!wizardError && <ErrorNotice error={wizardError} />}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disconnectOAuth.isPending || provisioning}
                      onClick={() => disconnectOAuth.mutate()}
                    >
                      <Unlink className="size-3.5" />
                      断开平台授权
                    </Button>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={provisioning}
                        onClick={() => setWizardOpen(false)}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          provisioning ||
                          !selectedGroupIds.length ||
                          oauthSession?.canCreateApiKey === false
                        }
                        onClick={() => void handleProvisionGroups()}
                      >
                        {provisioning
                          ? "签发连接并拉取中…"
                          : `签发加密连接并拉取模型（${selectedGroupIds.length}）`}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {wizardStage === "models" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-48 flex-1">
                      <Input
                        value={candidateFilter}
                        placeholder="搜索模型名、能力或适配器…"
                        onChange={(v) => setCandidateFilter(v)}
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setCandidateItems((prev) =>
                            prev.map((item) => ({ ...item, selected: item.recommended })),
                          )
                        }
                      >
                        全选推荐项
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setCandidateItems((prev) =>
                            prev.map((item) => ({ ...item, selected: false })),
                          )
                        }
                      >
                        清空选择
                      </Button>
                    </div>
                  </div>

                  {!groupedCandidates.length ? (
                    <Empty
                      title="没有匹配的模型能力"
                      detail="可以清空搜索条件，或检查上游连接返回的模型列表。"
                    />
                  ) : (
                    <div className="space-y-3">
                      {groupedCandidates.map(([groupKey, items]) => (
                        <div
                          key={groupKey}
                          className="overflow-hidden rounded-xl border border-border bg-card"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
                            <div className="min-w-0">
                              <span className="text-xs font-medium text-foreground">
                                {items[0].displayName}
                              </span>
                              <code className="ml-2 text-[10px] text-muted-foreground">
                                {items[0].model}
                              </code>
                            </div>
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              {PROTOCOL_BADGE_LABELS[items[0].protocol]}
                            </span>
                          </div>
                          <div className="divide-y divide-border">
                            {items.map((item) => {
                              const itemKey = `${item.connectionId}::${item.model}::${item.adapter}`;
                              const updateItem = (patch: Partial<CandidateDraft>) =>
                                setCandidateItems((prev) =>
                                  prev.map((row) =>
                                    row.connectionId === item.connectionId &&
                                    row.model === item.model &&
                                    row.adapter === item.adapter
                                      ? { ...row, ...patch }
                                      : row,
                                  ),
                                );
                              return (
                                <div key={itemKey} className="space-y-2 px-3 py-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <Checkbox
                                        checked={item.selected}
                                        disabled={batchImport.isPending}
                                        label={`${operationLabel(item.operation)}`}
                                        onCheckedChange={(checked) =>
                                          updateItem({ selected: checked })
                                        }
                                      />
                                      <code className="text-[10px] text-muted-foreground">
                                        {item.adapter}
                                      </code>
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[10px]">
                                      {item.recommended && (
                                        <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-600 dark:text-emerald-400">
                                          推荐
                                        </span>
                                      )}
                                      {item.existingDeploymentId && (
                                        <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">
                                          已存在将更新
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  {item.selected && (
                                    <div className="grid gap-2 pl-6 sm:grid-cols-2">
                                      <Input
                                        value={item.nameDraft}
                                        placeholder="展示名称"
                                        disabled={batchImport.isPending}
                                        onChange={(v) => updateItem({ nameDraft: v })}
                                      />
                                      <Input
                                        value={item.idDraft}
                                        placeholder="部署 ID"
                                        disabled={
                                          batchImport.isPending ||
                                          Boolean(item.existingDeploymentId)
                                        }
                                        onChange={(v) => updateItem({ idDraft: v })}
                                      />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {!!wizardError && <ErrorNotice error={wizardError} />}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <span className="text-xs text-muted-foreground">
                      已选 {selectedCandidates.length} / {candidateItems.length} 项能力
                    </span>
                    <div className="flex items-center gap-2">
                      {oauthSession?.connected && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={batchImport.isPending}
                          onClick={() => {
                            setWizardError(undefined);
                            setWizardStage("groups");
                          }}
                        >
                          返回分组
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={batchImport.isPending}
                        onClick={() => setWizardOpen(false)}
                      >
                        关闭
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!selectedCandidates.length || batchImport.isPending}
                        onClick={() => {
                          setWizardError(undefined);
                          batchImport.mutate(selectedCandidates);
                        }}
                      >
                        {batchImport.isPending
                          ? "正在导入…"
                          : `批量导入（${selectedCandidates.length} 项）`}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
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
