import type { TaskStatus } from "@modalplane/core/types";
import { ArrowRight, X } from "lucide-react";
import { forwardRef, type ReactNode, type TextareaHTMLAttributes } from "react";
import { Link } from "react-router-dom";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from "@/components/motion/alert";
import { AnimatedBadge, type AnimatedBadgeStatus } from "@/components/motion/animated-badge";
import { Button } from "@/components/motion/button";
import { Loader } from "@/components/motion/loader";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { message } from "@/lib/api.ts";
import { type ModalityKind, modalityLabels } from "@/lib/operations.ts";
import { cn } from "@/lib/utils";

const statusLabels: Record<TaskStatus, string> = {
  queued: "等待执行",
  running: "执行中",
  cancel_requested: "正在取消",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消",
};

const statusTone: Record<TaskStatus, AnimatedBadgeStatus> = {
  queued: "warning",
  running: "loading",
  cancel_requested: "warning",
  succeeded: "success",
  failed: "danger",
  canceled: "neutral",
};

const phaseLabels: Record<string, string> = {
  queued: "排队中",
  preparing: "准备输入",
  calling_model: "调用模型服务",
  extracting_frames: "抽样视频画面帧",
  waiting_remote: "等待远端处理",
  downloading_result: "接收生成产物",
  testing_pipeline: "链路回显测试",
  completed: "处理完成",
  canceled: "已取消",
  failed: "执行失败",
};

export const phaseLabel = (phase: string) =>
  Object.hasOwn(phaseLabels, phase) ? phaseLabels[phase] : phase;

export function Status({ value, phase }: { value: TaskStatus; phase?: string }) {
  const label =
    value === "running" && phase && Object.hasOwn(phaseLabels, phase)
      ? phaseLabels[phase]
      : statusLabels[value];
  return (
    <AnimatedBadge
      status={statusTone[value]}
      size="sm"
      pulse={value === "running" || value === "queued"}
      contentKey={`${value}-${phase ?? ""}`}
    >
      {label}
    </AnimatedBadge>
  );
}

export function Loading({ label = "正在加载…" }: { label?: string }) {
  return (
    <div className="flex min-h-60 flex-col items-center justify-center gap-3 py-12 text-muted-foreground">
      <Loader variant="comet" size={24} label={label} />
      <p className="text-xs">{label}</p>
    </div>
  );
}

export function ErrorNotice({ error, title = "操作未完成" }: { error: unknown; title?: string }) {
  return (
    <Alert variant="destructive" className="rounded-xl border border-destructive/25">
      <AlertIcon />
      <AlertContent>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{message(error)}</AlertDescription>
      </AlertContent>
    </Alert>
  );
}

export function Empty({
  title,
  detail,
  action,
  actionLabel = "前往工作台",
  actionTo = "/workspace",
}: {
  title: string;
  detail: string;
  action?: boolean;
  actionLabel?: string;
  actionTo?: string;
}) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="grid size-12 place-items-center rounded-2xl border border-accent/25 bg-accent/8 text-lg text-accent shadow-[0_0_24px_-10px_var(--accent)]">
        ◇
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="max-w-md text-xs leading-6 text-muted-foreground">{detail}</p>
      {action && (
        <RouterButtonLink to={actionTo} className="mt-1">
          {actionLabel}
          <ArrowRight className="size-3.5" />
        </RouterButtonLink>
      )}
    </div>
  );
}

export function PageHeading({
  eyebrow,
  title,
  detail,
  children,
}: {
  eyebrow: string;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
      <div className="min-w-0">
        <div className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
          <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
          {eyebrow}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-xs leading-6 text-muted-foreground sm:text-sm">
          {detail}
        </p>
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </header>
  );
}

export function ModalityFlowBadge({
  inputs,
  outputs,
}: {
  inputs: ModalityKind[];
  outputs: ModalityKind[];
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
      <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/80">
        {inputs.map((m) => modalityLabels[m]).join(" + ")}
      </span>
      <span aria-hidden="true">→</span>
      <span className="rounded bg-accent/10 px-1.5 py-0.5 font-medium text-accent">
        {outputs.map((m) => modalityLabels[m]).join(" / ")}
      </span>
    </div>
  );
}

export function LocalityBadge({ locality }: { locality: "local" | "external" | "demo" }) {
  if (locality === "demo") {
    return (
      <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300">
        测试 · 非 AI
      </span>
    );
  }
  if (locality === "external") {
    return (
      <span className="inline-flex items-center rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-300">
        云端服务
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
      本地服务
    </span>
  );
}

export const TextareaField = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function TextareaField({ className, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        "w-full rounded-xl border border-border bg-background/70 px-3.5 py-2.5 text-sm leading-relaxed text-foreground transition-colors outline-none placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...rest}
    />
  );
});

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel = "确认",
  confirmVariant = "destructive",
  busy = false,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  confirmVariant?: "primary" | "destructive";
  busy?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <MorphingModal
      viewId={open ? "confirm" : null}
      onClose={busy ? () => {} : onClose}
      placement="center"
      ariaLabel={title}
      className="max-w-md"
    >
      <div data-view="confirm" className="space-y-4 p-6">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy}
            aria-label="关闭弹窗"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
        <p className="text-xs leading-6 text-muted-foreground">{description}</p>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            size="sm"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "处理中…" : confirmLabel}
          </Button>
        </div>
      </div>
    </MorphingModal>
  );
}

export function RouterButtonLink({
  to,
  children,
  className,
  variant = "secondary",
}: {
  to: string;
  children: ReactNode;
  className?: string;
  variant?: "secondary" | "primary" | "ghost";
}) {
  const variantClass =
    variant === "primary"
      ? "border border-transparent bg-primary text-primary-foreground shadow-sm hover:bg-primary/90"
      : variant === "ghost"
        ? "border border-transparent bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        : "border border-border bg-card text-foreground shadow-[0_1px_2px_0_rgb(0_0_0_/_0.04)] hover:border-border-strong hover:bg-muted/50";
  return (
    <Link
      to={to}
      className={cn(
        "inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        variantClass,
        className,
      )}
    >
      {children}
    </Link>
  );
}
