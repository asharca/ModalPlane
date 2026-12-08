import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useDropzone } from "react-dropzone";
import { useNavigate, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, NativeSelect, Textarea, Input } from "@asharca/ui/controls";
import { ArrowUpRight, AudioLines, FileText, Film, Image, Mic, UploadCloud, WandSparkles, FlaskConical, X, ArrowRight } from "lucide-react";
import { operationLabels } from "@modalplane/core/types";
import type { Operation, PublicDeployment, AssetSnapshot, TaskRequest, TaskSnapshot, Json } from "@modalplane/core/types";
import { request, jsonRequest, formatBytes } from "../lib/api.ts";
import { useUser } from "../lib/user.ts";
import { PageHeading, ErrorNotice, Loading, Empty } from "../components/common.tsx";
const choices: { operation: Operation; icon: React.ReactNode; detail: string; group: string }[] = [
  { operation: "document.parse", icon: <FileText size={19} />, detail: "文档与版面", group: "understand" },
  { operation: "audio.transcribe", icon: <Mic size={19} />, detail: "声音转文字", group: "understand" },
  { operation: "image.describe", icon: <Image size={19} />, detail: "图片描述", group: "understand" },
  { operation: "video.describe", icon: <Film size={19} />, detail: "画面与时间线", group: "understand" },
  { operation: "audio.synthesize", icon: <AudioLines size={19} />, detail: "文字转声音", group: "generate" },
  { operation: "image.generate", icon: <Image size={19} />, detail: "文字转图片", group: "generate" },
  { operation: "video.generate", icon: <Film size={19} />, detail: "文字转视频", group: "generate" },
  { operation: "system.echo", icon: <FlaskConical size={19} />, detail: "不调用 AI", group: "understand" },
];
type Values = { text: string; parameters: Record<string, string | number> };
type FieldSchema = { type?: string; default?: string | number; minimum?: number; maximum?: number; description?: string };
export function Workspace() {
  const user = useUser(); const navigate = useNavigate(); const client = useQueryClient();
  const modelsQuery = useQuery({ queryKey: ["models", user.id], queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }) });
  const assetsQuery = useQuery({ queryKey: ["assets", user.id, "picker"], queryFn: () => request<{ items: AssetSnapshot[] }>("/api/v1/assets?limit=100") });
  const models = modelsQuery.data?.items ?? [];
  const [group, setGroup] = useState("understand"); const [operation, setOperation] = useState<Operation>("system.echo");
  const [deploymentId, setDeploymentId] = useState(""); const [file, setFile] = useState<File | null>(null);
  const [assetId, setAssetId] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>();
  const lastRequest = useRef<{ serialized: string; key: string } | null>(null);
  const uploaded = useRef<{ file: File; asset: AssetSnapshot } | null>(null);
  const submitting = useRef(false);
  const selectable = models.filter((model) => model.operation === operation);
  const selected = selectable.find((model) => model.id === deploymentId) ?? selectable[0];
  const { register, handleSubmit, reset, getValues } = useForm<Values>({ defaultValues: { text: "", parameters: {} } });
  useEffect(() => {
    if (models.length && !models.some((model) => model.operation === operation)) {
      const first = models[0]; setOperation(first.operation); setGroup(choices.find((choice) => choice.operation === first.operation)?.group ?? "understand");
    }
  }, [modelsQuery.data]);
  useEffect(() => {
    const properties = (selected?.parameterSchema.properties ?? {}) as Record<string, FieldSchema>;
    const defaults = Object.fromEntries(Object.entries(properties).filter(([, field]) => field.default !== undefined).map(([key, field]) => [key, field.default as string | number]));
    reset({ text: getValues("text"), parameters: defaults }); setError(undefined);
  }, [selected?.id, reset, getValues]);
  const dropzone = useDropzone({
    multiple: false, disabled: busy || !selected?.acceptedMimeTypes.length,
    maxSize: selected?.maxInputBytes ?? 0,
    accept: Object.fromEntries((selected?.acceptedMimeTypes ?? []).map((mime) => [mime, []])),
    onDropAccepted: ([next]) => { setFile(next); setAssetId(""); uploaded.current = null; setError(undefined); },
    onDropRejected: () => setError(new Error("文件格式或大小不符合模型限制。")),
  });
  const choose = (op: Operation) => { setOperation(op); setDeploymentId(""); setFile(null); setAssetId(""); uploaded.current = null; };
  const chooseGroup = (next: string) => {
    if (busy) return;
    setGroup(next);
    const entries = choices.filter((choice) => choice.group === next);
    const first = entries.find((choice) => models.some((model) => model.operation === choice.operation)) ?? entries[0];
    if (first) choose(first.operation);
  };
  const submit = handleSubmit(async (values) => {
    if (!selected || submitting.current) return;
    submitting.current = true; setBusy(true); setError(undefined);
    try {
      let input: TaskRequest["inputs"][number];
      if (selected.acceptsText) {
        if (!values.text.trim()) throw new Error("请输入待处理文字。");
        input = { type: "text", text: values.text };
      } else {
        let id = assetId;
        if (file) {
          if (uploaded.current?.file === file) id = uploaded.current.asset.id;
          else {
            const pending = await jsonRequest<{ asset: AssetSnapshot; uploadUrl: string }>("/api/v1/uploads", { filename: file.name, byteSize: file.size });
            const ready = await request<AssetSnapshot>(pending.uploadUrl, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: file });
            uploaded.current = { file, asset: ready }; id = ready.id;
          }
        }
        if (!id) throw new Error("请先上传文件或从资产库选择。");
        input = { type: "asset", assetId: id };
      }
      const parameters = Object.fromEntries(Object.entries(values.parameters).filter(([, value]) => value !== "" && value !== undefined)) as Record<string, Json>;
      const payload: TaskRequest = { operation, deploymentId: selected.id, inputs: [input], parameters };
      const serialized = JSON.stringify(payload);
      if (lastRequest.current?.serialized !== serialized) lastRequest.current = { serialized, key: crypto.randomUUID() };
      const result = await jsonRequest<{ task: TaskSnapshot }>("/api/v1/tasks", payload, { "Idempotency-Key": lastRequest.current.key });
      lastRequest.current = null;
      await client.invalidateQueries({ queryKey: ["tasks", user.id] });
      await client.invalidateQueries({ queryKey: ["assets", user.id] });
      navigate(`/tasks/${result.task.id}`);
    } catch (problem) { setError(problem); }
    finally { submitting.current = false; setBusy(false); }
  });
  if (modelsQuery.isPending) return <Loading />;
  if (modelsQuery.error) return <ErrorNotice error={modelsQuery.error} />;
  const properties = (selected?.parameterSchema.properties ?? {}) as Record<string, FieldSchema>;
  const compatibleAssets = (assetsQuery.data?.items ?? []).filter((asset) => asset.status === "ready" && selected?.acceptedMimeTypes.includes(asset.mimeType ?? "") && asset.byteSize <= selected.maxInputBytes);
  return <>
    <PageHeading eyebrow="MULTIMODAL WORKSPACE" title="让内容，跨越模态。" detail="选择目标与模型，把输入变成可复用的结果。"><span className="release-pill">FOUNDATION / 01</span></PageHeading>
    <div className="segmented" role="group" aria-label="能力分组"><Button variant={group === "understand" ? "secondary" : "ghost"} disabled={busy} onClick={() => chooseGroup("understand")}><FileText size={16} />理解内容</Button><Button variant={group === "generate" ? "secondary" : "ghost"} disabled={busy} onClick={() => chooseGroup("generate")}><WandSparkles size={16} />生成内容</Button></div>
    <div className="operation-grid">{choices.filter((choice) => choice.group === group && (choice.operation !== "system.echo" || models.some((m) => m.operation === "system.echo"))).map((choice) => { const available = models.some((model) => model.operation === choice.operation); return <button key={choice.operation} type="button" className={`operation-card ${choice.operation === operation ? "is-selected" : ""}`} disabled={!available || busy} onClick={() => choose(choice.operation)} aria-pressed={choice.operation === operation}><div className="operation-card-top">{choice.icon}{!available ? <small>未接入</small> : <ArrowUpRight size={14} />}</div><strong>{operationLabels[choice.operation]}</strong><span>{choice.detail}</span></button>; })}</div>
    {!selected ? <div className="panel"><Empty title={models.length ? "此分组尚未配置可用模型" : "尚未配置可用模型"} detail="请先按部署说明配置模型连接。平台不会把未连接的模型当作可用模型。" /><Button asChild variant="secondary"><Link to="/settings">查看配置说明 <ArrowRight size={15} /></Link></Button></div> : selected && <form onSubmit={submit} className="workbench-grid"><section className="panel input-panel"><div className="panel-title"><span className="step-number">01</span><h2>输入内容</h2><span className="muted">{selected.acceptsText ? "TEXT" : "FILE"}</span></div>{selected.locality === "demo" && <div className="notice notice--demo"><FlaskConical size={17} />这是链路测试，不调用 AI，不产生模型推理结果。</div>}{selected.acceptsText ? <><label htmlFor="task-text" className="sr-only">待处理文字</label><Textarea id="task-text" {...register("text")} maxLength={selected.maxTextChars} placeholder="输入你的内容…" rows={11} className="composer-text" disabled={busy} /><div className="input-foot">最多 {selected.maxTextChars.toLocaleString()} 个字符</div></> : <><div {...dropzone.getRootProps()} className={`dropzone ${dropzone.isDragActive ? "drag-active" : ""}`}><input {...dropzone.getInputProps()} aria-label="选择输入文件" /><span className="upload-icon"><UploadCloud size={27} /></span><h3>{file ? file.name : "拖入文件，或点击选择"}</h3><p>{file ? formatBytes(file.size) : `所选模型上限 ${formatBytes(selected.maxInputBytes)}`}</p><small>上传后校验真实格式；文件仅对当前账户可见。</small></div>{file && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setFile(null); uploaded.current = null; }}><X size={13} />移除选择</Button>}<div className="divider-label">或使用现有资产</div><label htmlFor="asset-select" className="sr-only">选择已上传文件</label><NativeSelect id="asset-select" value={assetId} disabled={busy} onChange={(event) => { setAssetId(event.target.value); setFile(null); }}><option value="">选择兼容的文件</option>{compatibleAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.filename} · {formatBytes(asset.byteSize)}</option>)}</NativeSelect>{assetsQuery.error && <ErrorNotice error={assetsQuery.error} />}</>}</section><aside className="panel config-panel"><div className="panel-title"><span className="step-number">02</span><h2>执行配置</h2></div><label htmlFor="model-select">模型部署<NativeSelect id="model-select" value={selected.id} disabled={busy} onChange={(event) => setDeploymentId(event.target.value)}>{selectable.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</NativeSelect></label><div className="model-meta"><span className={`locality locality--${selected.locality}`}>{selected.locality === "external" ? "云端处理" : selected.locality === "demo" ? "测试适配器" : "本地服务"}</span><code>{selected.model}</code></div>{selected.locality === "external" && <p className="privacy-note">本次输入会发送给管理员配置的云端模型服务。</p>}<div className="parameter-fields">{Object.entries(properties).map(([name, field]) => <label key={`${selected.id}-${name}`} htmlFor={`param-${name}`}>{({ voice: "音色", speed: "语速", language: "语言代码（可选）", delayMs: "测试延迟（毫秒）" } as Record<string, string>)[name] ?? name}<Input id={`param-${name}`} type={field.type === "number" || field.type === "integer" ? "number" : "text"} step={field.type === "integer" ? 1 : "any"} min={field.minimum} max={field.maximum} disabled={busy} {...register(`parameters.${name}`, { valueAsNumber: field.type === "number" || field.type === "integer" })} /></label>)}</div><div className="config-spacer" /><div className="config-summary"><span>操作</span><strong>{operationLabels[operation]}</strong><span>模型版本</span><code>{selected.revision}</code></div>{!!error && <ErrorNotice error={error} />}<Button type="submit" loading={busy} className="full-width" size="lg">{busy ? "正在提交…" : "开始执行"}<ArrowRight size={16} /></Button><small className="submit-hint">任务提交后可在任务中心查看进度。</small></aside></form>}
    <div className="workspace-note"><span className="note-dot" /><p><strong>输入、任务与产物，保持关联。</strong>每次执行独立保存；生成结果可以下载，并继续作为后续输入。</p><Link to="/tasks">查看任务 <ArrowUpRight size={15} /></Link></div>
  </>;
}
