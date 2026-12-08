import { AlertCircle, LoaderCircle, ArrowRight } from "lucide-react";
import { Button } from "@asharca/ui/controls";
import { Link } from "react-router-dom";
import type { TaskStatus } from "@modalplane/core/types";
import { message } from "../lib/api.ts";
const labels: Record<TaskStatus, string> = { queued: "等待执行", running: "执行中", cancel_requested: "正在取消", succeeded: "已完成", failed: "失败", canceled: "已取消" };
const phaseLabels: Record<string, string> = { waiting_remote: "等待远端结果" };
/** Readable phase for display; phases without a label are shown as their raw code. */
export const phaseLabel = (phase: string) => Object.hasOwn(phaseLabels, phase) ? phaseLabels[phase] : phase;
export function Status({ value, phase }: { value: TaskStatus; phase?: string }) { return <span className={`status status--${value}`}><span />{value === "running" && phase && Object.hasOwn(phaseLabels, phase) ? phaseLabels[phase] : labels[value]}</span>; }
export function Loading() { return <div className="empty"><LoaderCircle className="spin" size={22} /><p>正在加载…</p></div>; }
export function ErrorNotice({ error }: { error: unknown }) { return <div role="alert" className="notice notice--error"><AlertCircle size={17} /><span>{message(error)}</span></div>; }
export function Empty({ title, detail, action = false }: { title: string; detail: string; action?: boolean }) { return <div className="empty"><div className="empty-mark">◇</div><h3>{title}</h3><p>{detail}</p>{action && <Button asChild><Link to="/workspace">创建任务 <ArrowRight size={15} /></Link></Button>}</div>; }
export function PageHeading({ eyebrow, title, detail, children }: { eyebrow: string; title: string; detail: string; children?: React.ReactNode }) { return <header className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{detail}</p></div>{children}</header>; }
