import { ShieldCheck, Workflow, Blocks, Terminal } from "lucide-react";
import { PageHeading } from "../components/common.tsx";
export function Settings() {
  return <><PageHeading eyebrow="OPERATOR GUIDE" title="连接能力，而不是重复造轮子。" detail="本版由部署配置管理模型；还没有在线修改服务地址或凭据的管理接口。" /><div className="settings-grid"><section className="panel"><Terminal size={23} /><h2>启用一个模型部署</h2><p>在服务器编辑 <code>config/models.local.json</code>，填写真实的模型名、服务地址与版本，再设为 <code>enabled: true</code>。</p><pre className="code-block">{`{
  "adapter": "compatible.asr",
  "model": "实际服务暴露的模型名",
  "baseUrl": "http://模型服务:8000/v1",
  "apiKeyEnv": "COMPATIBLE_API_KEY",
  "enabled": true
}`}</pre><p>在 <code>.env</code> 中设置该环境变量，重启 API 与 Worker。模型是否真的兼容，需要与实际部署服务联调验证。</p></section><section className="panel"><ShieldCheck size={23} /><h2>凭据与数据边界</h2><p>模型凭据只从服务端环境读取。不要把密钥填到提示词、Git 提交或前端配置中。</p><p>本地服务与云端服务在目录中明确区分；任务执行时保留配置快照。上传文件和任务按账户隔离。</p><div className="notice">上线前必须使用 HTTPS、随机认证密钥，关闭测试适配器，并完成集成测试。</div></section><section className="panel"><Blocks size={23} /><h2>本版已实现的代码范围</h2><p>账户会话、能力目录、流式上传、私有资产、幂等任务、事务 outbox、独立 Worker 和结果展示。</p><p>包含 Echo 测试适配器，以及待真实服务联调的兼容 ASR / TTS 适配器。</p></section><section className="panel"><Workflow size={23} /><h2>后续里程碑</h2><p>迁移 OcrPlane 的 MinerU 和 Unlimited-OCR；增加对象存储、断点续传、视频理解及生成工作流。</p><p>尚未实现的能力不会冒充可用模型。完整范围与验证状态见仓库 <code>docs/</code>。</p></section></div></>;
}
