import { Link, useParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@asharca/ui/controls";
import { ArrowLeft, Download, LoaderCircle, Check, AlertCircle } from "lucide-react";
import type { ResultOutput, TaskSnapshot } from "@modalplane/core/types";
import { isTerminal } from "@modalplane/core/policy";
import { operationLabels } from "@modalplane/core/types";
import { useUser } from "../lib/user.ts";
import { request, formatTime } from "../lib/api.ts";
import { Empty, ErrorNotice, Loading, PageHeading, Status } from "../components/common.tsx";
function Output({ output }: { output: ResultOutput }) {
  const url = `/api/v1/assets/${output.assetId}/download`;
  return <section className="output-card"><header><strong>{output.filename}</strong><Button asChild size="sm" variant="secondary"><a href={url} download><Download size={14} />下载</a></Button></header>{output.kind === "audio" ? <audio controls src={url} preload="metadata" aria-label={output.filename} /> : output.kind === "video" ? <video controls src={url} preload="metadata" aria-label={output.filename}><track kind="captions" /></video> : output.kind === "image" ? <img src={url} alt={output.filename} /> : <pre className="text-result">{output.preview ?? "请下载文件查看完整内容。"}</pre>}{output.preview && output.preview.length >= 32_000 && <small>预览最多显示 32,000 个字符，完整结果请下载。</small>}</section>;
}
export function TaskDetail() {
  const { id } = useParams(); const user = useUser(); const client = useQueryClient();
  const query = useQuery({ queryKey: ["task", user.id, id], queryFn: ({ signal }) => request<TaskSnapshot>(`/api/v1/tasks/${id}`, { signal }), refetchInterval: (q) => q.state.data && isTerminal(q.state.data.status) ? false : 2000 });
  const events = useQuery({ queryKey: ["task-events", user.id, id, query.data?.status], queryFn: () => request<{ items: { id: string; message: string; createdAt: string }[] }>(`/api/v1/tasks/${id}/events`), refetchInterval: query.data && isTerminal(query.data.status) ? false : 3000 });
  const cancel = useMutation({ mutationFn: () => request<TaskSnapshot>(`/api/v1/tasks/${id}/cancel`, { method: "POST" }), onSuccess: async () => { await client.invalidateQueries({ queryKey: ["task", user.id, id] }); await client.invalidateQueries({ queryKey: ["tasks", user.id] }); } });
  if (query.isPending) return <Loading />;
  if (query.error || !query.data) return <ErrorNotice error={query.error} />;
  const task = query.data;
  return <><Link to="/tasks" className="back-link"><ArrowLeft size={15} />返回任务中心</Link><PageHeading eyebrow="TASK DETAILS" title={task.title} detail={`${operationLabels[task.operation]} · ${task.id}`}><Status value={task.status} /></PageHeading><div className="detail-grid"><section className="panel result-panel"><div className="panel-title"><h2>执行结果</h2>{!isTerminal(task.status) && <LoaderCircle size={17} className="spin" />}</div>{task.result ? <>{task.result.warnings.map((warning) => <div className="notice notice--demo" key={warning}><AlertCircle size={17} />{warning}</div>)}{task.result.outputs.map((output) => <Output key={output.assetId} output={output} />)}</> : task.status === "failed" ? <div className="empty"><AlertCircle size={27} /><h3>执行未完成</h3><code>{task.errorCode}</code><p>服务端没有自动重复提交不可安全重放的模型请求。</p><Button asChild variant="secondary"><Link to="/workspace">返回工作台</Link></Button></div> : task.status === "canceled" ? <Empty title="任务已取消" detail="没有生成最终结果。" /> : <div className="empty"><div className="processing-orbit"><LoaderCircle className="spin" size={32} /></div><h3>{task.status === "queued" ? "任务已进入队列" : task.status === "cancel_requested" ? "正在停止执行" : "正在处理内容"}</h3><p>当前阶段：<code>{task.phase}</code></p><small>状态自动刷新，无需重复提交。</small></div>}</section><aside className="panel task-inspector"><h2>执行信息</h2><dl><dt>模型部署</dt><dd>{task.deploymentName}</dd><dt>部署标识</dt><dd><code>{task.deploymentId}</code></dd><dt>创建时间</dt><dd>{formatTime(task.createdAt)}</dd><dt>完成时间</dt><dd>{task.completedAt ? formatTime(task.completedAt) : "尚未完成"}</dd><dt>执行中取消</dt><dd>{task.supportsCancel ? "支持" : "服务未声明支持"}</dd></dl>{!isTerminal(task.status) && <Button variant="danger-secondary" disabled={cancel.isPending || task.status === "cancel_requested" || (task.status === "running" && !task.supportsCancel)} onClick={() => cancel.mutate()}>取消任务</Button>}{cancel.error && <ErrorNotice error={cancel.error} />}<div className="inspector-divider" /><h3>事件记录</h3>{events.error && <ErrorNotice error={events.error} />}<div className="event-list">{events.data?.items.map((event) => <div className="event" key={event.id}><Check size={12} /><div><code>{event.message}</code><small>{formatTime(event.createdAt)}</small></div></div>)}</div></aside></div></>;
}
