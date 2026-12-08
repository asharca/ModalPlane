import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useDropzone, type FileRejection } from "react-dropzone";
import { useNavigate, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, NativeSelect, Textarea, Input } from "@asharca/ui/controls";
import { ArrowUpRight, FileText, UploadCloud, WandSparkles, FlaskConical, X, ArrowRight } from "lucide-react";
import type { Operation, PublicDeployment, AssetSnapshot, InputSlot, TaskRequest, TaskSnapshot, Json } from "@modalplane/core/types";
import { request, jsonRequest, formatBytes } from "../lib/api.ts";
import { operationCatalog, operationMeta, type OperationGroup } from "../lib/operations.ts";
import { useUser } from "../lib/user.ts";
import { PageHeading, ErrorNotice, Loading, Empty } from "../components/common.tsx";
type AssetSlot = Extract<InputSlot, { type: "asset" }>;
/** One chosen asset input: a local file (uploaded on submit, at most once) or an existing library asset. */
type AssetChoice = { kind: "file"; file: File } | { kind: "asset"; asset: AssetSnapshot };
type Values = { texts: Record<string, string>; parameters: Record<string, string | number> };
type FieldSchema = { type?: string; default?: string | number; minimum?: number; maximum?: number; description?: string };
const parameterLabels: Record<string, string> = { voice: "音色", speed: "语速", language: "语言代码（可选）", delayMs: "测试延迟（毫秒）" };
/** Slot MIME patterns are exact types or `type/*` wildcards; an empty list places no type restriction. */
function fits(slot: AssetSlot, mimeType: string | null, byteSize: number) {
  if (byteSize > slot.maxBytes) return false;
  if (!slot.mimeTypes.length) return true;
  const mime = (mimeType ?? "").toLowerCase();
  return !!mime && slot.mimeTypes.some((pattern) => pattern === mime || pattern === "*/*" || (pattern.endsWith("/*") && mime.startsWith(pattern.slice(0, -1))));
}
const choiceFits = (slot: AssetSlot, choice: AssetChoice) => choice.kind === "file" ? fits(slot, choice.file.type, choice.file.size) : fits(slot, choice.asset.mimeType, choice.asset.byteSize);
function rejectionMessage(slot: AssetSlot, rejections: FileRejection[]) {
  const code = rejections[0]?.errors[0]?.code;
  if (code === "file-too-large") return `文件超过“${slot.label}”的单个文件上限 ${formatBytes(slot.maxBytes)}。`;
  if (code === "file-invalid-type") return `“${slot.label}”不接受该文件格式。`;
  if (code === "too-many-files") return `“${slot.label}”最多选择 ${slot.maxItems} 个文件。`;
  return "文件格式或大小不符合模型限制。";
}
function AssetSlotField({ slot, picks, assets, busy, onChange, onError }: { slot: AssetSlot; picks: AssetChoice[]; assets: AssetSnapshot[]; busy: boolean; onChange: (next: AssetChoice[]) => void; onError: (problem: unknown) => void }) {
  const single = slot.maxItems === 1; const full = !single && picks.length >= slot.maxItems;
  const dropzone = useDropzone({
    multiple: !single, disabled: busy || full, maxSize: slot.maxBytes,
    accept: slot.mimeTypes.length ? Object.fromEntries(slot.mimeTypes.map((mime) => [mime, []])) : undefined,
    onDrop: (accepted, rejected) => {
      if (!single && picks.length + accepted.length > slot.maxItems) return onError(new Error(`“${slot.label}”最多选择 ${slot.maxItems} 个文件。`));
      onError(rejected.length ? new Error(rejectionMessage(slot, rejected)) : undefined);
      if (!accepted.length) return;
      const added = accepted.map((file): AssetChoice => ({ kind: "file", file }));
      onChange(single ? added.slice(0, 1) : [...picks, ...added]);
    },
  });
  const chosenAsset = single && picks[0]?.kind === "asset" ? picks[0].asset.id : "";
  const options = assets.filter((asset) => asset.status === "ready" && fits(slot, asset.mimeType, asset.byteSize) && (single || !picks.some((pick) => pick.kind === "asset" && pick.asset.id === asset.id)));
  const labelId = `slot-${slot.name}-label`;
  return <fieldset className="slot-field" aria-labelledby={labelId}>
    <div className="slot-label" id={labelId}>{slot.label}{slot.required ? <span className="required-mark" aria-hidden="true">*</span> : <span className="muted">可选</span>}</div>
    <div {...dropzone.getRootProps()} className={`dropzone ${dropzone.isDragActive ? "drag-active" : ""}`}><input {...dropzone.getInputProps()} aria-label={`选择“${slot.label}”文件`} aria-required={slot.required} /><span className="upload-icon"><UploadCloud size={27} /></span><h3>{full ? "已达到文件数量上限" : "拖入文件，或点击选择"}</h3><p>单个文件上限 {formatBytes(slot.maxBytes)}{single ? "" : ` · 最多 ${slot.maxItems} 个`}</p><small>上传后校验真实格式；文件仅对当前账户可见。</small></div>
    {!!picks.length && <ul className="slot-picks">{picks.map((pick, index) => { const name = pick.kind === "file" ? pick.file.name : pick.asset.filename; return <li key={pick.kind === "file" ? `file-${index}-${name}` : pick.asset.id}><span>{name}</span><small>{formatBytes(pick.kind === "file" ? pick.file.size : pick.asset.byteSize)} · {pick.kind === "file" ? "本地文件" : "资产库"}</small><Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`移除 ${name}`} onClick={() => onChange(picks.filter((_, at) => at !== index))}><X size={13} />移除</Button></li>; })}</ul>}
    <div className="divider-label">或使用现有资产</div>
    <label htmlFor={`slot-${slot.name}-asset`} className="sr-only">为“{slot.label}”选择已上传文件</label>
    <NativeSelect id={`slot-${slot.name}-asset`} value={chosenAsset} disabled={busy || full} onChange={(event) => {
      const asset = options.find((candidate) => candidate.id === event.target.value);
      onError(undefined);
      if (single) onChange(asset ? [{ kind: "asset", asset }] : []);
      else if (asset) onChange([...picks, { kind: "asset", asset }]);
    }}><option value="">{single ? "选择兼容的文件" : "添加兼容的文件"}</option>{options.map((asset) => <option key={asset.id} value={asset.id}>{asset.filename} · {formatBytes(asset.byteSize)}</option>)}</NativeSelect>
  </fieldset>;
}
export function Workspace() {
  const user = useUser(); const navigate = useNavigate(); const client = useQueryClient();
  const modelsQuery = useQuery({ queryKey: ["models", user.id], queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }) });
  const assetsQuery = useQuery({ queryKey: ["assets", user.id, "picker"], queryFn: () => request<{ items: AssetSnapshot[] }>("/api/v1/assets?limit=100") });
  const models = modelsQuery.data?.items ?? [];
  const [group, setGroup] = useState<OperationGroup>("understand"); const [operation, setOperation] = useState<Operation>("system.echo");
  const [deploymentId, setDeploymentId] = useState(""); const [picks, setPicks] = useState<Record<string, AssetChoice[]>>({});
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>();
  const lastRequest = useRef<{ serialized: string; key: string } | null>(null);
  /** File → uploaded asset, so a retried submission reuses the asset and keeps the same idempotent payload. */
  const [uploads] = useState(() => new WeakMap<File, AssetSnapshot>());
  const submitting = useRef(false);
  const selectable = models.filter((model) => model.operation === operation);
  const selected = selectable.find((model) => model.id === deploymentId) ?? selectable[0];
  const { register, handleSubmit, reset, getValues } = useForm<Values>({ defaultValues: { texts: {}, parameters: {} } });
  useEffect(() => {
    if (models.length && !models.some((model) => model.operation === operation)) {
      const first = models[0]; setOperation(first.operation); setGroup(operationMeta(first.operation, models).group);
    }
  }, [modelsQuery.data]);
  useEffect(() => {
    const properties = (selected?.parameterSchema.properties ?? {}) as Record<string, FieldSchema>;
    const defaults = Object.fromEntries(Object.entries(properties).filter(([, field]) => field.default !== undefined).map(([key, field]) => [key, field.default as string | number]));
    reset({ texts: getValues("texts"), parameters: defaults }); setError(undefined);
    setPicks((previous) => {
      const kept: Record<string, AssetChoice[]> = {};
      for (const slot of selected?.inputs ?? []) if (slot.type === "asset" && previous[slot.name]) kept[slot.name] = previous[slot.name].filter((choice) => choiceFits(slot, choice)).slice(0, slot.maxItems);
      return kept;
    });
  }, [selected?.id, reset, getValues]);
  const choose = (op: Operation) => { setOperation(op); setDeploymentId(""); setPicks({}); };
  const deployed = new Set(models.map((model) => model.operation));
  const catalog = operationCatalog(models).filter((meta) => deployed.has(meta.operation) || !meta.hideWhenUnavailable);
  const chooseGroup = (next: OperationGroup) => {
    if (busy) return;
    setGroup(next);
    const entries = catalog.filter((meta) => meta.group === next);
    const first = entries.find((meta) => deployed.has(meta.operation)) ?? entries[0];
    if (first) choose(first.operation);
  };
  const upload = async (file: File) => {
    const known = uploads.get(file);
    if (known) return known;
    const pending = await jsonRequest<{ asset: AssetSnapshot; uploadUrl: string }>("/api/v1/uploads", { filename: file.name, byteSize: file.size });
    const ready = await request<AssetSnapshot>(pending.uploadUrl, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: file });
    uploads.set(file, ready);
    return ready;
  };
  const submit = handleSubmit(async (values) => {
    if (!selected || submitting.current) return;
    submitting.current = true; setBusy(true); setError(undefined);
    try {
      const texts = values.texts;
      for (const slot of selected.inputs) {
        if (!slot.required) continue;
        if (slot.type === "text" && !texts[slot.name]?.trim()) throw new Error(`请输入“${slot.label}”。`);
        if (slot.type === "asset" && !picks[slot.name]?.length) throw new Error(`请为“${slot.label}”上传文件或从资产库选择。`);
      }
      const inputs: TaskRequest["inputs"] = [];
      for (const slot of selected.inputs) {
        if (slot.type === "text") {
          const text = texts[slot.name] ?? "";
          if (text.trim()) inputs.push({ slot: slot.name, type: "text", text });
          continue;
        }
        for (const pick of picks[slot.name] ?? []) inputs.push({ slot: slot.name, type: "asset", assetId: pick.kind === "asset" ? pick.asset.id : (await upload(pick.file)).id });
      }
      if (!inputs.length) throw new Error("请至少提供一项输入。");
      const parameters = Object.fromEntries(Object.entries(values.parameters).filter(([, value]) => value !== "" && value !== undefined)) as Record<string, Json>;
      const payload: TaskRequest = { operation, deploymentId: selected.id, inputs, parameters };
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
  const inputKinds = [...new Set(selected?.inputs.map((slot) => slot.type === "text" ? "TEXT" : "FILE"))].join(" + ");
  return <>
    <PageHeading eyebrow="MULTIMODAL WORKSPACE" title="让内容，跨越模态。" detail="选择目标与模型，把输入变成可复用的结果。"><span className="release-pill">FOUNDATION / 01</span></PageHeading>
    <div className="segmented" role="group" aria-label="能力分组"><Button variant={group === "understand" ? "secondary" : "ghost"} disabled={busy} onClick={() => chooseGroup("understand")}><FileText size={16} />理解内容</Button><Button variant={group === "generate" ? "secondary" : "ghost"} disabled={busy} onClick={() => chooseGroup("generate")}><WandSparkles size={16} />生成内容</Button></div>
    <div className="operation-grid">{catalog.filter((meta) => meta.group === group).map((meta) => { const available = deployed.has(meta.operation); return <button key={meta.operation} type="button" className={`operation-card ${meta.operation === operation ? "is-selected" : ""}`} disabled={!available || busy} onClick={() => choose(meta.operation)} aria-pressed={meta.operation === operation}><div className="operation-card-top"><meta.icon size={19} />{!available ? <small>未接入</small> : <ArrowUpRight size={14} />}</div><strong>{meta.label}</strong><span>{meta.detail}</span></button>; })}</div>
    {!selected ? <div className="panel"><Empty title={models.length ? "此分组尚未配置可用模型" : "尚未配置可用模型"} detail="请先按部署说明配置模型连接。平台不会把未连接的模型当作可用模型。" /><Button asChild variant="secondary"><Link to="/settings">查看配置说明 <ArrowRight size={15} /></Link></Button></div> : <form onSubmit={submit} className="workbench-grid">
      <section className="panel input-panel"><div className="panel-title"><span className="step-number">01</span><h2>输入内容</h2><span className="muted">{inputKinds}</span></div>
        {selected.locality === "demo" && <div className="notice notice--demo"><FlaskConical size={17} />这是链路测试，不调用 AI，不产生模型推理结果。</div>}
        {selected.inputs.map((slot) => slot.type === "text"
          ? <div className="slot-field" key={`${selected.id}-${slot.name}`}><label htmlFor={`slot-${slot.name}`} className="slot-label">{slot.label}{slot.required ? <span className="required-mark" aria-hidden="true">*</span> : <span className="muted">可选</span>}</label><Textarea id={`slot-${slot.name}`} {...register(`texts.${slot.name}`)} maxLength={slot.maxChars} aria-required={slot.required} placeholder="输入你的内容…" rows={11} className="composer-text" disabled={busy} /><div className="input-foot">最多 {slot.maxChars.toLocaleString()} 个字符</div></div>
          : <AssetSlotField key={`${selected.id}-${slot.name}`} slot={slot} picks={picks[slot.name] ?? []} assets={assetsQuery.data?.items ?? []} busy={busy} onError={setError} onChange={(next) => setPicks((previous) => ({ ...previous, [slot.name]: next }))} />)}
        {assetsQuery.error && selected.inputs.some((slot) => slot.type === "asset") && <ErrorNotice error={assetsQuery.error} />}
      </section>
      <aside className="panel config-panel"><div className="panel-title"><span className="step-number">02</span><h2>执行配置</h2></div><label htmlFor="model-select">模型部署<NativeSelect id="model-select" value={selected.id} disabled={busy} onChange={(event) => setDeploymentId(event.target.value)}>{selectable.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</NativeSelect></label><div className="model-meta"><span className={`locality locality--${selected.locality}`}>{selected.locality === "external" ? "云端处理" : selected.locality === "demo" ? "测试适配器" : "本地服务"}</span><code>{selected.model}</code></div>{selected.locality === "external" && <p className="privacy-note">本次输入会发送给管理员配置的云端模型服务。</p>}<div className="parameter-fields">{Object.entries(properties).map(([name, field]) => <label key={`${selected.id}-${name}`} htmlFor={`param-${name}`}>{parameterLabels[name] ?? field.description ?? name}<Input id={`param-${name}`} type={field.type === "number" || field.type === "integer" ? "number" : "text"} step={field.type === "integer" ? 1 : "any"} min={field.minimum} max={field.maximum} disabled={busy} {...register(`parameters.${name}`, { valueAsNumber: field.type === "number" || field.type === "integer" })} /></label>)}</div><div className="config-spacer" /><div className="config-summary"><span>操作</span><strong>{operationMeta(operation, models).label}</strong><span>模型版本</span><code>{selected.revision}</code></div>{!!error && <ErrorNotice error={error} />}<Button type="submit" loading={busy} className="full-width" size="lg">{busy ? "正在提交…" : "开始执行"}<ArrowRight size={16} /></Button><small className="submit-hint">任务提交后可在任务中心查看进度。</small></aside>
    </form>}
    <div className="workspace-note"><span className="note-dot" /><p><strong>输入、任务与产物，保持关联。</strong>每次执行独立保存；生成结果可以下载，并继续作为后续输入。</p><Link to="/tasks">查看任务 <ArrowUpRight size={15} /></Link></div>
  </>;
}
