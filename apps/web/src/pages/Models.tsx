import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@asharca/ui/controls";
import { Boxes, ArrowUpRight, ShieldCheck } from "lucide-react";
import type { PublicDeployment } from "@modalplane/core/types";
import { operationLabels } from "@modalplane/core/types";
import { useUser } from "../lib/user.ts";
import { request, formatBytes } from "../lib/api.ts";
import { PageHeading, Loading, ErrorNotice, Empty } from "../components/common.tsx";
export function Models() {
  const user = useUser();
  const query = useQuery({ queryKey: ["models", user.id], queryFn: () => request<{ items: PublicDeployment[] }>("/api/v1/models") });
  return <><PageHeading eyebrow="MODEL CATALOG" title="为任务选择合适的模型。" detail="只展示管理员明确启用的部署，不自动推断模型具备哪些能力。"><Button asChild variant="secondary"><Link to="/settings">配置说明<ArrowUpRight size={15} /></Link></Button></PageHeading>{query.isPending ? <Loading /> : query.error ? <ErrorNotice error={query.error} /> : !query.data?.items.length ? <Empty title="模型目录为空" detail="添加并验证服务连接后，在配置中启用对应部署。" /> : <div className="model-grid">{query.data.items.map((model) => <article className="panel model-card" key={model.id}><div className="model-card-top"><span className="model-icon"><Boxes size={23} /></span><span className={`locality locality--${model.locality}`}>{model.locality === "external" ? "云端" : model.locality === "demo" ? "测试 · 非 AI" : "本地"}</span></div><h2>{model.name}</h2><code>{model.model}</code><p>{operationLabels[model.operation]}</p><dl><dt>版本</dt><dd>{model.revision}</dd><dt>输入</dt><dd>{model.acceptsText ? `文字 · ${model.maxTextChars} 字符` : `文件 · ${formatBytes(model.maxInputBytes)}`}</dd><dt>执行中取消</dt><dd>{model.supportsCancel ? "支持" : "不支持"}</dd></dl><Button asChild variant="secondary" className="full-width"><Link to="/workspace">前往工作台<ArrowUpRight size={15} /></Link></Button></article>)}</div>}<div className="notice model-privacy"><ShieldCheck size={18} />服务地址和凭据保留在服务器端，不下发到模型目录。</div></>;
}
