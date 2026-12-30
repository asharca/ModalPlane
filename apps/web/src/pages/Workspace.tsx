import { isTerminal } from "@modalplane/core/policy";
import type {
  AssetSnapshot,
  InputSlot,
  Json,
  Operation,
  PublicDeployment,
  TaskRequest,
  TaskSnapshot,
} from "@modalplane/core/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  FileText,
  FlaskConical,
  FolderOpen,
  Search,
  Sparkles,
  UploadCloud,
  WandSparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type FileRejection, useDropzone } from "react-dropzone";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Empty,
  ErrorNotice,
  Loading,
  LocalityBadge,
  ModalityFlowBadge,
  PageHeading,
  RouterButtonLink,
  Status,
  TextareaField,
} from "@/components/common.tsx";
import { Alert, AlertContent, AlertDescription, AlertIcon } from "@/components/motion/alert";
import {
  AnimatedSelect,
  AnimatedSelectContent,
  AnimatedSelectItem,
  AnimatedSelectTrigger,
  AnimatedSelectValue,
} from "@/components/motion/animated-select";
import { Button } from "@/components/motion/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { Loader } from "@/components/motion/loader";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { Switch } from "@/components/motion/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RealtimeAsrPanel, RealtimeTtsBar } from "@/components/RealtimeAudioPanel.tsx";
import { formatBytes, formatQuotaCount, formatTime, jsonRequest, request } from "@/lib/api.ts";
import {
  type OperationGroup,
  operationCatalog,
  operationLabel,
  operationMeta,
  outputKindLabels,
} from "@/lib/operations.ts";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";
import { cn } from "@/lib/utils";

type AssetSlot = Extract<InputSlot, { type: "asset" }>;
type AssetChoice = { kind: "file"; file: File } | { kind: "asset"; asset: AssetSnapshot };

type FieldSchema = {
  type?: string;
  default?: string | number | boolean;
  minimum?: number;
  maximum?: number;
  enum?: Array<string | number>;
  description?: string;
};

const parameterLabels: Record<string, string> = {
  delayMs: "测试延迟（毫秒）",
  temperature: "采样温度",
  maxTokens: "最大输出 Token",
  detail: "图像理解精度",
  language: "语言",
  mode: "运行模式",
  voice: "音色",
  customVoice: "自定义音色 ID（可选，覆盖预设）",
  autoSegment: "长文本自动分句",
  maxSegmentUnits: "单段长度预算（字权重）",
  warmup: "预热请求",
  cfgScale: "指令引导强度（CFG Scale）",
  guidanceScaleRef: "参考音色引导强度（双分支 CFG）",
  guidanceScaleIns: "风格指令引导强度（双分支 CFG）",
  seed: "随机种子",
  maxNewTokens: "最大生成帧数（12.5 帧/秒）",
  topP: "Top-P 核采样",
  topK: "Top-K 采样（0 为关闭）",
  doSample: "随机采样（关闭为贪心）",
  repetitionPenalty: "重复惩罚系数",
  speaker: "说话人标签",
  speed: "语速",
  format: "音频格式",
  itn: "数字逆文本正则化",
  hotwords: "热词权重 JSON",
  size: "输出分辨率",
  aspectRatio: "画面比例",
  quality: "生成质量",
  count: "生成张数",
  maxFrames: "抽样帧数上限",
  seconds: "视频时长（秒）",
  backend: "解析引擎",
  effort: "解析档位",
  parseMethod: "解析模式",
  formulaEnable: "识别数学公式",
  tableEnable: "识别表格结构",
  imageAnalysis: "分析内嵌图片",
  startPage: "起始页码（从 0 开始）",
  endPage: "结束页码",
};

const enumOptionLabels: Record<string, Record<string, string>> = {
  voice: {
    "warm-companion": "标准女声 (warm-companion)",
    "steady-narrator": "沉稳男声 (steady-narrator)",
  },
  mode: {
    auto: "自动判断 (auto)",
    preset: "预置音色 (preset)",
    zero_shot: "零样本克隆 (zero_shot)",
    instruct: "风格指令 (instruct)",
    cross_lingual: "跨语种 / 细粒度 (cross_lingual)",
    "2pass": "二遍流式 (2pass)",
    online: "纯在线流式 (online)",
    offline: "离线整段 (offline)",
  },
};

function fits(slot: AssetSlot, mimeType: string | null, byteSize: number) {
  if (byteSize > slot.maxBytes) return false;
  if (!slot.mimeTypes.length) return true;
  const mime = (mimeType ?? "").toLowerCase();
  return (
    !!mime &&
    slot.mimeTypes.some(
      (pattern) =>
        pattern === mime ||
        pattern === "*/*" ||
        (pattern.endsWith("/*") && mime.startsWith(pattern.slice(0, -1))),
    )
  );
}

const choiceFits = (slot: AssetSlot, choice: AssetChoice) =>
  choice.kind === "file"
    ? fits(slot, choice.file.type, choice.file.size)
    : fits(slot, choice.asset.mimeType, choice.asset.byteSize);

function rejectionMessage(slot: AssetSlot, rejections: FileRejection[]) {
  const code = rejections[0]?.errors[0]?.code;
  if (code === "file-too-large")
    return `文件超过“${slot.label}”的单个文件上限 ${formatBytes(slot.maxBytes)}。`;
  if (code === "file-invalid-type") return `“${slot.label}”不接受该文件格式。`;
  if (code === "too-many-files") return `“${slot.label}”最多选择 ${slot.maxItems} 个文件。`;
  return "文件格式或大小不符合模型限制。";
}

function LocalFilePreview({ choice }: { choice: AssetChoice }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const mime = choice.kind === "file" ? choice.file.type : (choice.asset.mimeType ?? "");
  const name = choice.kind === "file" ? choice.file.name : choice.asset.filename;

  useEffect(() => {
    if (choice.kind !== "file") {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(choice.file);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [choice]);

  const src = choice.kind === "asset" ? `/api/v1/assets/${choice.asset.id}/download` : objectUrl;
  if (!src) return null;

  if (mime.startsWith("image/")) {
    return (
      <img
        src={src}
        alt={name}
        className="size-10 shrink-0 rounded-lg border border-border object-cover"
      />
    );
  }
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-muted text-muted-foreground">
      <FileText className="size-4" />
    </span>
  );
}

function AssetSlotField({
  slot,
  picks,
  assets,
  busy,
  onChange,
  onError,
}: {
  slot: AssetSlot;
  picks: AssetChoice[];
  assets: AssetSnapshot[];
  busy: boolean;
  onChange: (next: AssetChoice[]) => void;
  onError: (problem: unknown) => void;
}) {
  const single = slot.maxItems === 1;
  const full = !single && picks.length >= slot.maxItems;
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [search, setSearch] = useState("");

  const dropzone = useDropzone({
    multiple: !single,
    disabled: busy || full,
    maxSize: slot.maxBytes,
    accept: slot.mimeTypes.length
      ? Object.fromEntries(slot.mimeTypes.map((mime) => [mime, []]))
      : undefined,
    onDrop: (accepted, rejected) => {
      if (!single && picks.length + accepted.length > slot.maxItems) {
        onError(new Error(`“${slot.label}”最多选择 ${slot.maxItems} 个文件。`));
        return;
      }
      onError(rejected.length ? new Error(rejectionMessage(slot, rejected)) : undefined);
      if (!accepted.length) return;
      const added = accepted.map((file): AssetChoice => ({ kind: "file", file }));
      onChange(single ? added.slice(0, 1) : [...picks, ...added]);
    },
  });

  const compatibleAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assets.filter(
      (asset) =>
        asset.status === "ready" &&
        fits(slot, asset.mimeType, asset.byteSize) &&
        (single || !picks.some((pick) => pick.kind === "asset" && pick.asset.id === asset.id)) &&
        (!q || asset.filename.toLowerCase().includes(q)),
    );
  }, [assets, picks, search, single, slot]);

  return (
    <fieldset className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <span>{slot.label}</span>
          {slot.required ? (
            <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">
              必填
            </span>
          ) : (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
              可选
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || full}
          onClick={() => setLibraryOpen(true)}
        >
          <FolderOpen className="size-3.5" />
          从资产库选择
        </Button>
      </div>

      <div
        {...dropzone.getRootProps()}
        className={cn(
          "flex min-h-44 cursor-pointer flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border bg-muted/30 p-6 text-center transition-colors",
          dropzone.isDragActive && "border-accent bg-accent/10",
          (busy || full) && "cursor-not-allowed opacity-60",
        )}
      >
        <input
          {...dropzone.getInputProps()}
          aria-label={`选择“${slot.label}”文件`}
          aria-required={slot.required}
        />
        <span className="grid size-11 place-items-center rounded-xl border border-border bg-card text-accent">
          <UploadCloud className="size-5" />
        </span>
        <div className="space-y-1">
          <p className="text-xs font-medium text-foreground">
            {full ? "已达到文件数量上限" : "拖入文件到此处，或点击浏览"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            单个文件上限 {formatBytes(slot.maxBytes)}
            {single ? "" : ` · 最多 ${slot.maxItems} 个`}
          </p>
          {slot.mimeTypes.length > 0 && (
            <p className="max-w-lg text-[10px] text-muted-foreground/80">
              支持格式：{slot.mimeTypes.slice(0, 4).join(" · ")}
              {slot.mimeTypes.length > 4 ? ` 等 ${slot.mimeTypes.length} 种` : ""}
            </p>
          )}
        </div>
      </div>

      {!!picks.length && (
        <ul className="grid gap-2">
          {picks.map((pick, index) => {
            const name = pick.kind === "file" ? pick.file.name : pick.asset.filename;
            const size = pick.kind === "file" ? pick.file.size : pick.asset.byteSize;
            return (
              <li
                key={pick.kind === "file" ? `file-${index}-${name}` : pick.asset.id}
                className="flex items-center gap-3 rounded-xl border border-border bg-card/70 px-3 py-2"
              >
                <LocalFilePreview choice={pick} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">{name}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {formatBytes(size)} · {pick.kind === "file" ? "待上传本地文件" : "私有资产库"}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`移除 ${name}`}
                  onClick={() => onChange(picks.filter((_, at) => at !== index))}
                >
                  <X className="size-3.5" />
                  移除
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <MorphingModal
        viewId={libraryOpen ? "asset-picker" : null}
        onClose={() => setLibraryOpen(false)}
        placement="center"
        ariaLabel={`为“${slot.label}”选择资产`}
        className="max-w-2xl"
      >
        <div data-view="asset-picker" className="space-y-4 p-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                为“{slot.label}”选择现有资产
              </h2>
              <p className="text-xs text-muted-foreground">
                仅展示与当前模型格式和大小限制兼容的已就绪资产。
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="关闭资产选择"
              onClick={() => setLibraryOpen(false)}
            >
              <X className="size-4" />
            </Button>
          </div>

          <Input
            leftIcon={<Search className="size-4" />}
            placeholder="搜索文件名…"
            value={search}
            onChange={setSearch}
          />

          <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {!compatibleAssets.length ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                没有找到兼容的已上传资产，可以直接在工作台拖入新文件。
              </p>
            ) : (
              compatibleAssets.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => {
                    onError(undefined);
                    onChange(
                      single ? [{ kind: "asset", asset }] : [...picks, { kind: "asset", asset }],
                    );
                    setLibraryOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-xl border border-border bg-background/60 px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-muted/60"
                >
                  <LocalFilePreview choice={{ kind: "asset", asset }} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-foreground">{asset.filename}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {asset.mimeType ?? "未知格式"} · {formatBytes(asset.byteSize)} ·{" "}
                      {formatTime(asset.createdAt)}
                    </p>
                  </div>
                  <span className="text-[11px] font-medium text-primary">选择</span>
                </button>
              ))
            )}
          </div>
        </div>
      </MorphingModal>
    </fieldset>
  );
}

export function Workspace() {
  const user = useUser();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const modelsQuery = useQuery({
    queryKey: ["models", user.id],
    queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }),
  });
  const assetsQuery = useQuery({
    queryKey: ["assets", user.id, "picker"],
    queryFn: () => request<{ items: AssetSnapshot[] }>("/api/v1/assets?limit=100"),
  });
  const recentTasksQuery = useQuery({
    queryKey: ["tasks", user.id, "recent-strip"],
    queryFn: ({ signal }) =>
      request<{ items: TaskSnapshot[] }>("/api/v1/tasks?limit=4&offset=0", { signal }),
    refetchInterval: (q) =>
      q.state.data?.items.some((task) => !isTerminal(task.status)) ? 3000 : false,
  });

  const models = modelsQuery.data?.items ?? [];
  const [groupFilter, setGroupFilter] = useState<"all" | OperationGroup>("all");
  const [operation, setOperation] = useState<Operation>("text.generate");
  const [deploymentId, setDeploymentId] = useState("");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [parameters, setParameters] = useState<Record<string, string | number | boolean>>({});
  const [picks, setPicks] = useState<Record<string, AssetChoice[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  const lastRequest = useRef<{ serialized: string; key: string } | null>(null);
  const [uploads] = useState(() => new WeakMap<File, AssetSnapshot>());
  const submitting = useRef(false);
  const lastSelectedId = useRef<string | undefined>(undefined);

  const selectable = models.filter((model) => model.operation === operation);
  const selected = selectable.find((model) => model.id === deploymentId) ?? selectable[0];

  // Ensure a valid default operation when models load and no explicit query selection is pending.
  useEffect(() => {
    if (!models.length) return;
    if (searchParams.get("operation") || searchParams.get("deploymentId")) return;
    if (!models.some((model) => model.operation === operation)) {
      setOperation(models[0].operation);
    }
  }, [models, operation, searchParams]);

  // Hydrate operation, deployment, text and asset selections from URL query parameters.
  useEffect(() => {
    if (!models.length) return;
    const reqOp = searchParams.get("operation");
    const reqDep = searchParams.get("deploymentId");
    const reqAssetId = searchParams.get("assetId");
    const reqSlot = searchParams.get("slot");
    const reqText = searchParams.get("text");

    if (!reqOp && !reqDep && !reqAssetId && !reqText) return;
    if (reqAssetId && assetsQuery.isPending) return;

    let resolvedOp = operation;
    let resolvedDepId = deploymentId;
    if (reqDep && models.some((m) => m.id === reqDep)) {
      const target = models.find((m) => m.id === reqDep)!;
      resolvedOp = target.operation;
      resolvedDepId = target.id;
      setOperation(target.operation);
      setDeploymentId(target.id);
    } else if (reqOp && models.some((m) => m.operation === reqOp)) {
      resolvedOp = reqOp;
      resolvedDepId = "";
      setOperation(reqOp);
      setDeploymentId("");
    }

    if (reqText) {
      setTexts((prev) => ({ ...prev, [reqSlot || "text"]: reqText, prompt: reqText }));
    }

    if (reqAssetId && assetsQuery.data?.items.length) {
      const found = assetsQuery.data.items.find((a) => a.id === reqAssetId);
      if (found) {
        const targetDep =
          (resolvedDepId ? models.find((m) => m.id === resolvedDepId) : undefined) ??
          models.find((m) => m.operation === resolvedOp);
        const targetSlot =
          targetDep?.inputs.find(
            (s): s is AssetSlot =>
              s.type === "asset" &&
              (!reqSlot || s.name === reqSlot) &&
              fits(s, found.mimeType, found.byteSize),
          ) ??
          targetDep?.inputs.find(
            (s): s is AssetSlot => s.type === "asset" && fits(s, found.mimeType, found.byteSize),
          );
        if (targetSlot) {
          setPicks({ [targetSlot.name]: [{ kind: "asset", asset: found }] });
        }
      }
    }

    setSearchParams({}, { replace: true });
  }, [
    assetsQuery.data?.items,
    assetsQuery.isPending,
    deploymentId,
    models,
    operation,
    searchParams,
    setSearchParams,
  ]);

  // Reset default parameters & filter incompatible picks when selected deployment changes
  useEffect(() => {
    if (!selected || lastSelectedId.current === selected.id) return;
    lastSelectedId.current = selected.id;
    const props = (selected.parameterSchema.properties ?? {}) as Record<string, FieldSchema>;
    const defaults: Record<string, string | number | boolean> = {};
    for (const [key, field] of Object.entries(props)) {
      if (field.default !== undefined) defaults[key] = field.default;
    }
    setParameters(defaults);
    setError(undefined);
    setPicks((previous) => {
      const kept: Record<string, AssetChoice[]> = {};
      for (const slot of selected.inputs) {
        if (slot.type === "asset" && previous[slot.name]) {
          kept[slot.name] = previous[slot.name]
            .filter((choice) => choiceFits(slot, choice))
            .slice(0, slot.maxItems);
        }
      }
      return kept;
    });
  }, [selected]);

  const deployedOps = new Set(models.map((model) => model.operation));
  const catalog = operationCatalog(models).filter(
    (meta) => deployedOps.has(meta.operation) || !meta.hideWhenUnavailable,
  );
  const visibleCatalog = catalog.filter(
    (meta) => groupFilter === "all" || meta.group === groupFilter,
  );

  const chooseOperation = (op: Operation) => {
    if (busy) return;
    setOperation(op);
    setDeploymentId("");
    setPicks({});
  };

  const upload = async (file: File) => {
    const known = uploads.get(file);
    if (known) return known;
    const pending = await jsonRequest<{ asset: AssetSnapshot; uploadUrl: string }>(
      "/api/v1/uploads",
      { filename: file.name, byteSize: file.size },
    );
    const ready = await request<AssetSnapshot>(pending.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    uploads.set(file, ready);
    return ready;
  };

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!selected || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      for (const slot of selected.inputs) {
        if (!slot.required) continue;
        if (slot.type === "text" && !texts[slot.name]?.trim()) {
          throw new Error(`请输入“${slot.label}”。`);
        }
        if (slot.type === "asset" && !picks[slot.name]?.length) {
          throw new Error(`请为“${slot.label}”上传文件或从资产库选择。`);
        }
      }

      const inputs: TaskRequest["inputs"] = [];
      for (const slot of selected.inputs) {
        if (slot.type === "text") {
          const text = texts[slot.name] ?? "";
          if (text.trim()) inputs.push({ slot: slot.name, type: "text", text });
          continue;
        }
        for (const pick of picks[slot.name] ?? []) {
          const assetId = pick.kind === "asset" ? pick.asset.id : (await upload(pick.file)).id;
          inputs.push({ slot: slot.name, type: "asset", assetId });
        }
      }
      if (!inputs.length) throw new Error("请至少提供一项输入。");

      const schemaProps = (selected.parameterSchema.properties ?? {}) as Record<
        string,
        FieldSchema
      >;
      const cleanedParams: Record<string, Json> = {};
      for (const [key, value] of Object.entries(parameters)) {
        if (value === "" || value === undefined || Number.isNaN(value)) continue;
        const field = schemaProps[key];
        if (field?.type === "integer" || field?.type === "number") {
          cleanedParams[key] = Number(value);
        } else {
          cleanedParams[key] = value;
        }
      }

      const payload: TaskRequest = {
        operation,
        deploymentId: selected.id,
        inputs,
        parameters: cleanedParams,
      };
      const serialized = JSON.stringify(payload);
      if (lastRequest.current?.serialized !== serialized) {
        lastRequest.current = { serialized, key: crypto.randomUUID() };
      }

      const result = await jsonRequest<{ task: TaskSnapshot }>("/api/v1/tasks", payload, {
        "Idempotency-Key": lastRequest.current.key,
      });
      lastRequest.current = null;
      toast.success("任务已提交", `${selected.name} · 正在队列执行`);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["tasks", user.id] }),
        client.invalidateQueries({ queryKey: ["assets", user.id] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
      navigate(`/tasks/${result.task.id}`);
    } catch (problem) {
      setError(problem);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  if (modelsQuery.isPending) return <Loading />;
  if (modelsQuery.error) return <ErrorNotice error={modelsQuery.error} />;

  const properties = (selected?.parameterSchema.properties ?? {}) as Record<string, FieldSchema>;
  const recentTasks = recentTasksQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="UNIFIED MULTIMODAL WORKBENCH"
        title="统一多模态工作台"
        detail="文字、文档、图片、音频、视频统一入口提交，在独立队列中安全执行并保存可复用产物。"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-border bg-card px-3 py-1 text-[11px] text-muted-foreground tabular-nums">
            已接入 {models.length} 个部署
          </span>
          <span className="rounded-full border border-border bg-card px-3 py-1 text-[11px] text-muted-foreground tabular-nums">
            活跃任务 {user.quotas.activeTasks} / {formatQuotaCount(user.quotas.maxActiveTasks)}
          </span>
          {user.role === "admin" ? (
            <RouterButtonLink to="/admin/models" variant="primary">
              配置模型
            </RouterButtonLink>
          ) : (
            <RouterButtonLink to="/pricing">查看方案</RouterButtonLink>
          )}
        </div>
      </PageHeading>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={groupFilter}
          onValueChange={(value) => setGroupFilter(value as "all" | OperationGroup)}
          variant="pill"
        >
          <TabsList>
            <TabsTrigger value="all">全部能力</TabsTrigger>
            <TabsTrigger value="understand" icon={<FileText className="size-3.5" />}>
              理解与解析
            </TabsTrigger>
            <TabsTrigger value="generate" icon={<WandSparkles className="size-3.5" />}>
              生成与合成
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <span className="text-xs text-muted-foreground">已接入 {models.length} 个模型部署</span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {visibleCatalog.map((meta) => {
          const count = models.filter((m) => m.operation === meta.operation).length;
          const available = count > 0;
          const isSelected = meta.operation === operation && available;
          return (
            <Card
              key={meta.operation}
              variant={isSelected ? "outlined" : "muted"}
              size="compact"
              className={cn(
                "relative overflow-hidden py-0 transition-all duration-200",
                available
                  ? "mp-surface-elevated cursor-pointer hover:-translate-y-0.5 hover:border-border-strong"
                  : "opacity-55",
                isSelected &&
                  "border-accent/60 bg-gradient-to-b from-accent/10 to-card ring-1 ring-accent/35 shadow-[0_12px_30px_-18px_var(--accent)]",
              )}
            >
              <button
                type="button"
                disabled={!available || busy}
                onClick={() => chooseOperation(meta.operation)}
                aria-pressed={isSelected}
                className="flex h-full w-full flex-col justify-between gap-3 p-4 text-left outline-none disabled:cursor-not-allowed"
              >
                <div className="flex w-full items-center justify-between">
                  <span
                    className={cn(
                      "grid size-8 place-items-center rounded-lg border border-border bg-background",
                      isSelected ? "text-accent" : "text-muted-foreground",
                    )}
                  >
                    <meta.icon className="size-4" />
                  </span>
                  {available ? (
                    <span className="rounded-full bg-background/80 px-2 py-0.5 text-[10px] font-medium text-foreground/80">
                      {count} 个可用
                    </span>
                  ) : (
                    <span className="text-[10px] text-muted-foreground">未接入</span>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-foreground">{meta.label}</div>
                  <p className="line-clamp-1 text-[11px] text-muted-foreground">{meta.detail}</p>
                  <ModalityFlowBadge
                    inputs={meta.inputModalities}
                    outputs={meta.outputModalities}
                  />
                </div>
              </button>
            </Card>
          );
        })}
      </div>

      {!selected ? (
        <Card>
          <CardContent>
            <Empty
              title={models.length ? "当前能力暂无已启用的模型部署" : "尚未配置任何可用模型"}
              detail={
                user.role === "admin"
                  ? "前往“模型配置管理”添加 API 连接与模型部署，或编辑服务端 config/models.local.json。"
                  : "请联系部署管理员接入并启用至少一个模型部署，平台不会把未接入的能力伪装为可用。"
              }
              action
              actionLabel={user.role === "admin" ? "前往模型配置管理" : "查看部署说明"}
              actionTo={user.role === "admin" ? "/admin/models" : "/settings"}
            />
          </CardContent>
        </Card>
      ) : (
        <form
          onSubmit={submit}
          className="grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(310px,1fr)]"
        >
          <Card className="mp-surface-elevated flex flex-col gap-0 py-0">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border py-4">
              <div className="space-y-0.5">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-accent">
                    01
                  </span>
                  输入内容
                </CardTitle>
                <CardDescription className="text-xs">
                  {operationMeta(operation, models).label} · 支持按槽位组合多模态输入
                </CardDescription>
              </div>
              <ModalityFlowBadge
                inputs={operationMeta(operation, models).inputModalities}
                outputs={operationMeta(operation, models).outputModalities}
              />
            </CardHeader>

            <CardContent className="flex flex-1 flex-col gap-5 py-5">
              {selected.locality === "demo" && (
                <Alert variant="warning">
                  <AlertIcon>
                    <FlaskConical className="size-4" />
                  </AlertIcon>
                  <AlertContent>
                    <AlertDescription>
                      当前为链路测试适配器，不调用任何 AI 模型，仅用于验证队列、存储与下载流程。
                    </AlertDescription>
                  </AlertContent>
                </Alert>
              )}

              {selected.operation === "audio.transcribe" && selected.streaming?.includes("ws") && (
                <RealtimeAsrPanel
                  deploymentId={selected.id}
                  parameters={
                    Object.fromEntries(
                      Object.entries(parameters).filter(
                        ([, v]) => v !== "" && v !== undefined && !Number.isNaN(v),
                      ),
                    ) as Record<string, Json>
                  }
                  disabled={busy}
                  onUseText={(text) => {
                    const targetOp = models.some((m) => m.operation === "text.generate")
                      ? "text.generate"
                      : models.some((m) => m.operation === "audio.synthesize")
                        ? "audio.synthesize"
                        : operation;
                    if (targetOp !== operation) chooseOperation(targetOp);
                    setTexts({ text });
                  }}
                />
              )}

              {selected.inputs.map((slot) =>
                slot.type === "text" ? (
                  <div key={`${selected.id}-${slot.name}`} className="flex flex-1 flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor={`slot-${slot.name}`}
                        className="flex items-center gap-2 text-xs font-medium text-foreground"
                      >
                        <span>{slot.label}</span>
                        {slot.required ? (
                          <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">
                            必填
                          </span>
                        ) : (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            可选
                          </span>
                        )}
                      </label>
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {(texts[slot.name] ?? "").length.toLocaleString()} /{" "}
                        {slot.maxChars.toLocaleString()} 字
                      </span>
                    </div>
                    <TextareaField
                      id={`slot-${slot.name}`}
                      value={texts[slot.name] ?? ""}
                      maxLength={slot.maxChars}
                      aria-required={slot.required}
                      disabled={busy}
                      rows={slot.required ? 8 : 3}
                      placeholder={
                        slot.required
                          ? "在此输入文本、提示词或指令…（⌘/Ctrl + Enter 提交）"
                          : "可选补充提示词…"
                      }
                      onChange={(e) =>
                        setTexts((prev) => ({ ...prev, [slot.name]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          void submit();
                        }
                      }}
                      className={slot.required ? "min-h-44 flex-1" : "min-h-20"}
                    />
                  </div>
                ) : (
                  <AssetSlotField
                    key={`${selected.id}-${slot.name}`}
                    slot={slot}
                    picks={picks[slot.name] ?? []}
                    assets={assetsQuery.data?.items ?? []}
                    busy={busy}
                    onError={setError}
                    onChange={(next) => setPicks((prev) => ({ ...prev, [slot.name]: next }))}
                  />
                ),
              )}

              {selected.operation === "audio.synthesize" && selected.streaming?.includes("ws") && (
                <RealtimeTtsBar
                  deploymentId={selected.id}
                  text={texts.text ?? ""}
                  instruction={texts.instruction}
                  promptText={texts.prompt_text}
                  refText={texts.ref_text}
                  hasReferenceAudio={Boolean(picks.reference_audio?.[0])}
                  resolveReferenceAssetId={
                    picks.reference_audio?.[0]
                      ? async () => {
                          const choice = picks.reference_audio[0];
                          if (choice.kind === "asset") return choice.asset.id;
                          return (await upload(choice.file)).id;
                        }
                      : undefined
                  }
                  parameters={
                    Object.fromEntries(
                      Object.entries(parameters).filter(
                        ([, v]) => v !== "" && v !== undefined && !Number.isNaN(v),
                      ),
                    ) as Record<string, Json>
                  }
                  disabled={busy}
                />
              )}

              {assetsQuery.error && selected.inputs.some((s) => s.type === "asset") && (
                <ErrorNotice error={assetsQuery.error} />
              )}
            </CardContent>
          </Card>

          <Card className="mp-surface-elevated flex flex-col gap-0 py-0">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border py-4">
              <div className="space-y-0.5">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-accent">
                    02
                  </span>
                  模型与参数配置
                </CardTitle>
                <CardDescription className="text-xs">
                  选择已接入的模型部署并调整运行参数
                </CardDescription>
              </div>
            </CardHeader>

            <CardContent className="flex flex-1 flex-col gap-4 py-5">
              <div className="flex flex-col gap-1.5">
                <span className="block text-xs font-medium text-foreground">模型部署</span>
                <AnimatedSelect
                  value={selected.id}
                  disabled={busy}
                  onValueChange={(value) => setDeploymentId(value)}
                  className="block w-full"
                >
                  <AnimatedSelectTrigger className="w-full" ariaLabel="选择模型部署">
                    <AnimatedSelectValue placeholder="选择模型部署" />
                  </AnimatedSelectTrigger>
                  <AnimatedSelectContent>
                    {selectable.map((model) => (
                      <AnimatedSelectItem
                        key={model.id}
                        value={model.id}
                        label={model.name}
                        description={`${model.model} · ${model.revision}`}
                      />
                    ))}
                  </AnimatedSelectContent>
                </AnimatedSelect>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2">
                <LocalityBadge locality={selected.locality} />
                <code className="truncate text-[11px] text-muted-foreground">{selected.model}</code>
              </div>

              {selected.locality === "external" && (
                <Alert variant="info">
                  <AlertIcon />
                  <AlertContent>
                    <AlertDescription>
                      本次输入将通过服务端加密连接发送至管理员配置的外部云端服务。
                    </AlertDescription>
                  </AlertContent>
                </Alert>
              )}

              {Object.keys(properties).length > 0 && (
                <div className="space-y-3 border-t border-border pt-3">
                  <div className="text-[11px] font-medium text-muted-foreground">运行参数</div>
                  {Object.entries(properties).map(([name, field]) => {
                    const label = parameterLabels[name] ?? field.description ?? name;
                    if (field.type === "boolean") {
                      return (
                        <div
                          key={`${selected.id}-${name}`}
                          className="flex items-center justify-between rounded-xl border border-border bg-background/50 px-3 py-2"
                        >
                          <span className="text-xs text-foreground">{label}</span>
                          <Switch
                            checked={Boolean(parameters[name])}
                            disabled={busy}
                            ariaLabel={label}
                            onCheckedChange={(checked) =>
                              setParameters((prev) => ({ ...prev, [name]: checked }))
                            }
                          />
                        </div>
                      );
                    }
                    if (Array.isArray(field.enum) && field.enum.length > 0) {
                      return (
                        <div key={`${selected.id}-${name}`} className="flex flex-col gap-1.5">
                          <span className="block text-xs font-medium text-foreground">{label}</span>
                          <AnimatedSelect
                            value={String(parameters[name] ?? field.enum[0])}
                            disabled={busy}
                            onValueChange={(value) =>
                              setParameters((prev) => ({ ...prev, [name]: value }))
                            }
                            className="block w-full"
                          >
                            <AnimatedSelectTrigger className="w-full" ariaLabel={label}>
                              <AnimatedSelectValue />
                            </AnimatedSelectTrigger>
                            <AnimatedSelectContent>
                              {field.enum.map((opt) => {
                                const val = String(opt);
                                return (
                                  <AnimatedSelectItem
                                    key={val}
                                    value={val}
                                    label={enumOptionLabels[name]?.[val] ?? val}
                                  />
                                );
                              })}
                            </AnimatedSelectContent>
                          </AnimatedSelect>
                        </div>
                      );
                    }
                    const isNum = field.type === "number" || field.type === "integer";
                    return (
                      <Input
                        key={`${selected.id}-${name}`}
                        id={`param-${name}`}
                        label={label}
                        type={isNum ? "number" : "text"}
                        step={field.type === "integer" ? 1 : "any"}
                        min={field.minimum}
                        max={field.maximum}
                        disabled={busy}
                        value={parameters[name] === undefined ? "" : String(parameters[name])}
                        onChange={(value) => setParameters((prev) => ({ ...prev, [name]: value }))}
                      />
                    );
                  })}
                </div>
              )}

              <div className="mt-auto space-y-3 border-t border-border pt-4">
                <dl className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                  <dt className="text-muted-foreground">产出类型</dt>
                  <dd className="text-right font-medium text-foreground">
                    {selected.outputs.map((k) => outputKindLabels[k]).join("、")}
                  </dd>
                  <dt className="text-muted-foreground">模型版本</dt>
                  <dd className="text-right font-mono text-muted-foreground">
                    {selected.revision}
                  </dd>
                  <dt className="text-muted-foreground">执行中取消</dt>
                  <dd className="text-right text-muted-foreground">
                    {selected.supportsCancel ? "支持" : "排队阶段可取消"}
                  </dd>
                </dl>

                {!!error && <ErrorNotice error={error} />}

                <Button type="submit" size="lg" disabled={busy} className="w-full">
                  {busy ? (
                    <>
                      <Loader variant="spinner" size={16} label="提交中" />
                      正在提交任务…
                    </>
                  ) : (
                    <>
                      <Sparkles className="size-4" />
                      开始执行
                      <ArrowRight className="size-4" />
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </form>
      )}

      {recentTasks.length > 0 && (
        <Card variant="muted" size="compact" className="gap-0 py-0">
          <CardHeader className="flex flex-row items-center justify-between py-3">
            <CardTitle className="text-xs font-semibold text-muted-foreground">
              最近提交的任务
            </CardTitle>
            <Link
              to="/tasks"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              全部任务 <ArrowUpRight className="size-3.5" />
            </Link>
          </CardHeader>
          <CardContent className="grid gap-2 pb-4 sm:grid-cols-2 lg:grid-cols-4">
            {recentTasks.map((task) => (
              <Link
                key={task.id}
                to={`/tasks/${task.id}`}
                className="flex flex-col justify-between gap-2 rounded-xl border border-border bg-card/80 p-3 transition-colors hover:border-border-strong"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-foreground">
                    {task.title || operationLabel(task.operation)}
                  </span>
                  <Status value={task.status} phase={task.phase} />
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span className="truncate">{task.deploymentName}</span>
                  <span>{formatTime(task.createdAt)}</span>
                </div>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
