import type { InputSlot, PublicDeployment } from "@modalplane/core/types";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Boxes, Search, ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
  Empty,
  ErrorNotice,
  Loading,
  LocalityBadge,
  ModalityFlowBadge,
  PageHeading,
  RouterButtonLink,
} from "@/components/common.tsx";
import { Alert, AlertContent, AlertDescription, AlertIcon } from "@/components/motion/alert";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { formatBytes, request } from "@/lib/api.ts";
import { operationMeta, outputKindLabels } from "@/lib/operations.ts";
import { useUser } from "@/lib/user.ts";

const describeSlot = (slot: InputSlot) =>
  slot.type === "text"
    ? `文字 · 最多 ${slot.maxChars.toLocaleString()} 字符`
    : `文件 · ${slot.mimeTypes.length ? slot.mimeTypes.slice(0, 4).join("、") : "任意格式"}${slot.mimeTypes.length > 4 ? " 等" : ""} · ≤ ${formatBytes(slot.maxBytes)}${slot.maxItems > 1 ? ` · 最多 ${slot.maxItems} 个` : ""}`;

export function Models() {
  const user = useUser();
  const [localityFilter, setLocalityFilter] = useState<"all" | "local" | "external" | "demo">(
    "all",
  );
  const [search, setSearch] = useState("");

  const query = useQuery({
    queryKey: ["models", user.id],
    queryFn: () => request<{ items: PublicDeployment[] }>("/api/v1/models"),
  });

  const items = (query.data?.items ?? []).filter((model) => {
    if (localityFilter !== "all" && model.locality !== localityFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      model.name.toLowerCase().includes(q) ||
      model.model.toLowerCase().includes(q) ||
      model.operation.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <PageHeading
        eyebrow="MODEL CATALOG"
        title="已启用的模型目录"
        detail="只展示管理员明确配置并启用的部署。凭据与服务端点始终留在服务端。"
      >
        <div className="flex items-center gap-2">
          {user.role === "admin" ? (
            <RouterButtonLink to="/admin/models">
              管理连接与部署
              <ArrowUpRight className="size-3.5" />
            </RouterButtonLink>
          ) : (
            <RouterButtonLink to="/settings">
              配置说明
              <ArrowUpRight className="size-3.5" />
            </RouterButtonLink>
          )}
        </div>
      </PageHeading>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={localityFilter}
          onValueChange={(v) => setLocalityFilter(v as typeof localityFilter)}
          variant="pill"
        >
          <TabsList>
            <TabsTrigger value="all">全部部署</TabsTrigger>
            <TabsTrigger value="local">本地服务</TabsTrigger>
            <TabsTrigger value="external">云端服务</TabsTrigger>
            <TabsTrigger value="demo">测试适配器</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="w-60">
          <Input
            leftIcon={<Search className="size-3.5" />}
            placeholder="搜索模型名或能力…"
            value={search}
            onChange={setSearch}
          />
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
              title="没有符合条件的模型部署"
              detail="管理员可以在线添加连接与部署，或在服务端 config/models.local.json 中启用部署。"
              action={user.role === "admin"}
              actionLabel="前往模型配置管理"
              actionTo="/admin/models"
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((model) => {
            const meta = operationMeta(model.operation, query.data?.items ?? []);
            return (
              <Card
                key={model.id}
                className="mp-surface-elevated flex flex-col gap-0 py-0 transition-all duration-200 hover:-translate-y-0.5 hover:border-border-strong"
              >
                <CardHeader className="space-y-3 border-b border-border py-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="grid size-10 place-items-center rounded-xl border border-border bg-muted/50 text-accent">
                      <Boxes className="size-5" />
                    </span>
                    <LocalityBadge locality={model.locality} />
                  </div>
                  <div>
                    <CardTitle className="text-base">{model.name}</CardTitle>
                    <code className="mt-1 block truncate text-[11px] text-muted-foreground">
                      {model.model}
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground/90">{meta.label}</span>
                    <ModalityFlowBadge
                      inputs={meta.inputModalities}
                      outputs={meta.outputModalities}
                    />
                  </div>
                </CardHeader>

                <CardContent className="flex-1 py-4">
                  <dl className="space-y-2.5 text-xs">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">版本</dt>
                      <dd className="font-mono text-foreground">{model.revision}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">输出类型</dt>
                      <dd className="text-right font-medium text-foreground">
                        {model.outputs.map((k) => outputKindLabels[k]).join("、")}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">执行中取消</dt>
                      <dd className="text-muted-foreground">
                        {model.supportsCancel ? "支持" : "不支持"}
                      </dd>
                    </div>
                    <div className="border-t border-border pt-2.5">
                      <dt className="mb-1.5 text-[11px] text-muted-foreground">输入槽约束</dt>
                      <dd className="space-y-1.5">
                        {model.inputs.map((slot) => (
                          <div
                            key={slot.name}
                            className="rounded-lg bg-muted/40 px-2.5 py-1.5 text-[11px]"
                          >
                            <span className="font-medium text-foreground">
                              {slot.label}
                              {slot.required ? "" : "（可选）"}
                            </span>
                            <span className="block text-[10px] text-muted-foreground">
                              {describeSlot(slot)}
                            </span>
                          </div>
                        ))}
                      </dd>
                    </div>
                  </dl>
                </CardContent>

                <CardFooter className="pt-0 pb-4">
                  <RouterButtonLink
                    to={`/workspace?operation=${encodeURIComponent(model.operation)}&deploymentId=${encodeURIComponent(model.id)}`}
                    className="w-full"
                  >
                    在工作台使用
                    <ArrowUpRight className="size-3.5" />
                  </RouterButtonLink>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}

      <Alert variant="info">
        <AlertIcon>
          <ShieldCheck className="size-4" />
        </AlertIcon>
        <AlertContent>
          <AlertDescription>
            所有上游服务地址与 API 密钥仅保存在服务端加密存储或环境变量中，永远不会下发至浏览器。
          </AlertDescription>
        </AlertContent>
      </Alert>
    </div>
  );
}
