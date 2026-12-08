import { useState } from "react";
import { useForm } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Layers3, ArrowRight, AudioLines, FileText, Film, KeyRound } from "lucide-react";
import { Button, Input } from "@asharca/ui/controls";
import { authClient } from "../lib/auth.ts";
import { request } from "../lib/api.ts";
import { ErrorNotice, Loading } from "../components/common.tsx";
type Values = { email: string; password: string; name: string };
/** Better Auth redirects a failed SSO callback back here with `?error=<code>`. */
function ssoErrorMessage(code: string) {
  if (["signup_disabled", "account_not_linked", "unable_to_link_account"].includes(code)) return "该 SSO 账号尚未开通 ModalPlane，请联系管理员用同一邮箱创建账户。";
  if (code === "email_not_verified") return "SSO 账号的邮箱尚未验证，请先在 SSO 完成邮箱验证。";
  return "SSO 登录未完成，请重试。";
}
export function Login() {
  const { data: session, isPending } = authClient.useSession();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState<unknown>();
  const navigate = useNavigate();
  const config = useQuery({ queryKey: ["public-config"], queryFn: () => request<{ allowSignUp: boolean; sso: { providerId: string; name: string } | null }>("/api/config") });
  const ssoError = new URLSearchParams(useLocation().search).get("error");
  const { register, handleSubmit, formState: { isSubmitting, errors } } = useForm<Values>();
  if (isPending) return <Loading />;
  if (session) return <Navigate to="/workspace" replace />;
  const submit = handleSubmit(async (values) => {
    setError(undefined);
    try {
      const result = mode === "register" ? await authClient.signUp.email(values) : await authClient.signIn.email({ email: values.email, password: values.password });
      if (result.error) throw new Error(result.error.message ?? "认证失败");
      navigate("/workspace", { replace: true });
    } catch (problem) { setError(problem); }
  });
  const sso = config.data?.sso;
  const signInWithSso = async () => {
    if (!sso) return;
    setError(undefined);
    const result = await authClient.signIn.social({ provider: sso.providerId, callbackURL: `${window.location.origin}/workspace`, errorCallbackURL: `${window.location.origin}/login` });
    if (result.error) setError(new Error(result.error.message ?? "SSO 登录失败"));
  };
  return <div className="login-screen"><section className="login-story"><div className="login-brand"><Layers3 /> ModalPlane<span>.</span></div><div><div className="eyebrow">ONE WORKSPACE. MANY MODALITIES.</div><h1>让内容，<br />跨越模态。</h1><p>从文档到文字，从文字到声音。<br />在同一工作台连接模型、管理任务与产物。</p><div className="modality-line"><FileText /><span /> <AudioLines /><span /><Film /></div></div><small>Foundation release · 从可靠的任务链路开始</small></section><section className="login-panel"><form onSubmit={submit} className="login-form"><div className="eyebrow">YOUR WORKSPACE</div><h2>{mode === "login" ? "欢迎回来" : "创建工作空间"}</h2><p>使用你的账户进入 ModalPlane。</p>{ssoError && <p role="alert" className="field-error">{ssoErrorMessage(ssoError)}</p>}{sso && mode === "login" && <><Button type="button" variant="secondary" className="full-width" onClick={signInWithSso}><KeyRound size={16} />使用 {sso.name} 登录</Button><div className="divider-label">或使用邮箱密码</div></>}{mode === "register" && <label>名称<Input autoComplete="name" {...register("name", { required: mode === "register", maxLength: 80 })} /></label>}<label>邮箱<Input type="email" autoComplete="email" {...register("email", { required: true })} /></label><label>密码<Input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} {...register("password", { required: true, minLength: mode === "register" ? 12 : 1, maxLength: 128 })} /></label>{errors.password && <p role="alert" className="field-error">注册密码至少 12 个字符。</p>}{!!error && <ErrorNotice error={error} />}{config.error && <ErrorNotice error={config.error} />}<Button type="submit" loading={isSubmitting} className="full-width">{mode === "login" ? "登录工作台" : "创建账户"}<ArrowRight size={16} /></Button>{config.data?.allowSignUp && <Button type="button" variant="ghost" onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "还没有账户？注册" : "已有账户？登录"}</Button>}{config.data && !config.data.allowSignUp && <small>注册未开放，请联系部署管理员创建账户。</small>}</form></section></div>;
}
