import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  FileText,
  Film,
  Image as ImageIcon,
  KeyRound,
  Lock,
  MessageSquareText,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { BrandMark } from "@/components/BrandMark.tsx";
import { ErrorNotice, Loading } from "@/components/common.tsx";
import { Button } from "@/components/motion/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { ThemeToggle } from "@/components/motion/theme-toggle";
import { request } from "@/lib/api.ts";
import { authClient } from "@/lib/auth.ts";

type Values = { email: string; password: string; name: string };

function ssoErrorMessage(code: string) {
  if (["signup_disabled", "account_not_linked", "unable_to_link_account"].includes(code)) {
    return "该 SSO 账号尚未开通 ModalPlane，请联系管理员用同一邮箱创建账户。";
  }
  if (code === "email_not_verified") {
    return "SSO 账号的邮箱尚未验证，请先在 SSO 完成邮箱验证。";
  }
  return "SSO 登录未完成，请重试。";
}

const MODALITIES = [
  { icon: MessageSquareText, label: "文本生成" },
  { icon: FileText, label: "文档解析" },
  { icon: ImageIcon, label: "图像理解与生成" },
  { icon: AudioLines, label: "语音转写与合成" },
  { icon: Film, label: "视频理解与生成" },
];

export function Login() {
  const { data: session, isPending } = authClient.useSession();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState<unknown>();
  const navigate = useNavigate();
  const config = useQuery({
    queryKey: ["public-config"],
    queryFn: () =>
      request<{ allowSignUp: boolean; sso: { providerId: string; name: string } | null }>(
        "/api/config",
      ),
  });
  const ssoError = new URLSearchParams(useLocation().search).get("error");
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { isSubmitting, errors },
  } = useForm<Values>({ defaultValues: { email: "", password: "", name: "" } });

  if (isPending) return <Loading />;
  if (session) return <Navigate to="/workspace" replace />;

  const submit = handleSubmit(async (values) => {
    setError(undefined);
    try {
      const result =
        mode === "register"
          ? await authClient.signUp.email(values)
          : await authClient.signIn.email({ email: values.email, password: values.password });
      if (result.error) throw new Error(result.error.message ?? "认证失败");
      navigate("/workspace", { replace: true });
    } catch (problem) {
      setError(problem);
    }
  });

  const sso = config.data?.sso;
  const signInWithSso = async () => {
    if (!sso) return;
    setError(undefined);
    const result = await authClient.signIn.social({
      provider: sso.providerId,
      callbackURL: `${window.location.origin}/workspace`,
      errorCallbackURL: `${window.location.origin}/login`,
    });
    if (result.error) setError(new Error(result.error.message ?? "SSO 登录失败"));
  };

  return (
    <div className="relative grid min-h-dvh bg-background lg:grid-cols-2">
      <div className="fixed top-4 right-4 z-20 flex items-center gap-2">
        <Link
          to="/pricing"
          className="hidden h-9 items-center rounded-full border border-border bg-card/80 px-3.5 text-xs font-medium text-muted-foreground backdrop-blur transition-colors hover:border-border-strong hover:text-foreground sm:inline-flex"
        >
          定价方案
        </Link>
        <ThemeToggle
          variant="circle-blur"
          start="top-right"
          className="grid size-9 place-items-center rounded-full border border-border bg-card/80 text-foreground backdrop-blur"
          iconClassName="size-4"
        />
      </div>

      <section className="mp-hero-mesh relative hidden flex-col justify-between overflow-hidden border-r border-border bg-muted/30 p-12 lg:flex">
        <div aria-hidden="true" className="mp-grid-fade pointer-events-none absolute inset-0" />

        <div className="relative flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
            <BrandMark className="size-8 rounded-[10px] shadow-sm" />
            <span>
              ModalPlane<span className="text-accent">.</span>
            </span>
          </Link>
          <div className="flex items-center gap-2">
            <Link
              to="/"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card/75 px-3 text-[11px] font-medium text-foreground backdrop-blur transition-colors hover:border-border-strong"
            >
              <ArrowLeft className="size-3" />
              官网首页
            </Link>
            <Link
              to="/pricing"
              className="inline-flex h-8 items-center rounded-full border border-border bg-card/75 px-3 text-[11px] font-medium text-muted-foreground backdrop-blur transition-colors hover:border-border-strong hover:text-foreground"
            >
              定价方案
            </Link>
          </div>
        </div>

        <div className="relative max-w-xl space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-accent/25 bg-card/80 px-3 py-1 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase backdrop-blur">
            <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
            Apache-2.0 · Unified Multimodal Workbench
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl xl:text-[2.7rem] xl:leading-[1.16]">
            统一连接所有模态，
            <br />
            <span className="mp-text-gradient">让输入与产物自由流转。</span>
          </h1>
          <p className="text-sm leading-7 text-muted-foreground">
            文字、文档、图片、音频与视频统一进入任务队列执行。每次运行独立隔离、可追踪、可复用产物继续下一跳。
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {MODALITIES.map((item) => (
              <span
                key={item.label}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/80 px-3 py-1.5 text-xs text-foreground/90 backdrop-blur"
              >
                <item.icon className="size-3.5 text-accent" />
                {item.label}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2">
            {[
              { icon: ShieldCheck, title: "Apache-2.0", desc: "开源可商用自托管" },
              { icon: Lock, title: "AES-256-GCM", desc: "凭据服务端加密隔离" },
              { icon: Terminal, title: "MCP 就绪", desc: "12 工具 · OpenAPI 3.1" },
            ].map((item) => (
              <div
                key={item.title}
                className="rounded-2xl border border-border bg-card/65 p-3.5 backdrop-blur"
              >
                <item.icon className="size-4 text-accent" />
                <div className="mt-2 text-xs font-semibold text-foreground">{item.title}</div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">{item.desc}</div>
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-muted-foreground">
          基于 PostgreSQL + pg-boss 原子队列与私有流式资产存储 · 无隐藏遥测
        </p>
      </section>

      <section className="flex flex-col items-center justify-center p-6 sm:p-10">
        <div className="mb-4 flex w-full max-w-md items-center justify-between lg:hidden">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            返回官网首页
          </Link>
          <Link
            to="/pricing"
            className="text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            定价方案
          </Link>
        </div>

        <Card className="mp-surface-elevated w-full max-w-md rounded-3xl border">
          <CardHeader>
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-foreground lg:hidden">
              <BrandMark className="size-5 rounded-md" />
              ModalPlane
            </div>
            <CardTitle className="text-2xl">
              {mode === "login" ? "登录工作台" : "创建账号"}
            </CardTitle>
            <CardDescription>使用你的 ModalPlane 账户进入统一多模态工作空间。</CardDescription>
          </CardHeader>

          <CardContent>
            <form onSubmit={submit} className="space-y-4">
              {ssoError && <ErrorNotice error={new Error(ssoErrorMessage(ssoError))} />}
              {sso && mode === "login" && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full"
                    onClick={signInWithSso}
                  >
                    <KeyRound className="size-4" />
                    使用 {sso.name} 登录
                  </Button>
                  <div className="flex items-center gap-3 py-1 text-[11px] text-muted-foreground">
                    <span className="h-px flex-1 bg-border" />
                    <span>或使用邮箱密码</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                </>
              )}

              {mode === "register" && (
                <Input
                  label="名称"
                  autoComplete="name"
                  value={watch("name")}
                  {...register("name", { required: mode === "register", maxLength: 80 })}
                  onChange={(value) => setValue("name", value, { shouldValidate: true })}
                />
              )}

              <Input
                label="邮箱"
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                value={watch("email")}
                {...register("email", { required: true })}
                onChange={(value) => setValue("email", value, { shouldValidate: true })}
              />

              <Input
                label="密码"
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                placeholder="输入登录密码"
                value={watch("password")}
                error={errors.password ? "注册密码至少 12 个字符。" : undefined}
                {...register("password", {
                  required: true,
                  minLength: mode === "register" ? 12 : 1,
                  maxLength: 128,
                })}
                onChange={(value) => setValue("password", value, { shouldValidate: true })}
              />

              {!!error && <ErrorNotice error={error} />}
              {config.error && <ErrorNotice error={config.error} />}

              <Button type="submit" disabled={isSubmitting} className="w-full">
                {isSubmitting ? "正在提交…" : mode === "login" ? "登录工作台" : "创建账户"}
                <ArrowRight className="size-4" />
              </Button>

              {config.data?.allowSignUp && (
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  onClick={() => setMode(mode === "login" ? "register" : "login")}
                >
                  {mode === "login" ? "还没有账户？注册" : "已有账户？登录"}
                </Button>
              )}

              {config.data && !config.data.allowSignUp && (
                <p className="text-center text-[11px] text-muted-foreground">
                  当前未开放自助注册，请联系管理员创建账户。
                </p>
              )}
            </form>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
