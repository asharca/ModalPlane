import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@asharca/ui/controls";
import { Plus, ChevronLeft, ChevronRight, ArrowUpRight } from "lucide-react";
import type { TaskSnapshot } from "@modalplane/core/types";
import { operationLabel } from "../lib/operations.ts";
import { isTerminal } from "@modalplane/core/policy";
import { useUser } from "../lib/user.ts";
import { request, formatTime } from "../lib/api.ts";
import { Empty, ErrorNotice, Loading, PageHeading, Status } from "../components/common.tsx";
export function Tasks() {
  const user = useUser(); const [offset, setOffset] = useState(0); const limit = 25;
  const query = useQuery({ queryKey: ["tasks", user.id, offset], queryFn: ({ signal }) => request<{ items: TaskSnapshot[] }>(`/api/v1/tasks?limit=${limit}&offset=${offset}`, { signal }), refetchInterval: (q) => q.state.data?.items.some((task) => !isTerminal(task.status)) ? 3000 : false });
  return <><PageHeading eyebrow="EXECUTION HISTORY" title="任务中心" detail="每次执行都有独立的记录、模型来源与产物。"><Button asChild><Link to="/workspace"><Plus size={16} />新建任务</Link></Button></PageHeading><section className="panel table-panel">{query.isPending ? <Loading /> : query.error ? <ErrorNotice error={query.error} /> : !query.data?.items.length ? <Empty title="这里还没有任务" detail="从工作台选择一个已配置的模型，开始第一次执行。" action /> : <div className="table-scroll"><table><thead><tr><th>任务</th><th>操作</th><th>模型部署</th><th>状态</th><th>创建时间</th><th><span className="sr-only">详情</span></th></tr></thead><tbody>{query.data.items.map((task) => <tr key={task.id}><td><Link to={`/tasks/${task.id}`} className="task-title">{task.title}</Link><code className="row-id">{task.id.slice(0, 8)}</code></td><td>{operationLabel(task.operation)}</td><td>{task.deploymentName}</td><td><Status value={task.status} phase={task.phase} /></td><td className="nowrap muted">{formatTime(task.createdAt)}</td><td><Link to={`/tasks/${task.id}`} aria-label={`查看任务 ${task.title}`}><ArrowUpRight size={16} /></Link></td></tr>)}</tbody></table></div>}</section><div className="pagination"><span>第 {offset / limit + 1} 页 · 每页最多 {limit} 条</span><Button variant="ghost" size="sm" disabled={!offset} onClick={() => setOffset(offset - limit)}><ChevronLeft size={14} />上一页</Button><Button variant="ghost" size="sm" disabled={(query.data?.items.length ?? 0) < limit} onClick={() => setOffset(offset + limit)}>下一页<ChevronRight size={14} /></Button></div></>;
}
