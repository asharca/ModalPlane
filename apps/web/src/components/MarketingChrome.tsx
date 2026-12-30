import { ArrowUpRight, BookOpen, Menu, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { BrandMark } from "@/components/BrandMark.tsx";
import { ThemeToggle } from "@/components/motion/theme-toggle";
import { authClient } from "@/lib/auth.ts";
import { EASE_OUT } from "@/lib/ease";
import { DOCS_ZH_URL, GITHUB_RELEASES_URL, GITHUB_REPO_URL } from "@/lib/pricing.ts";
import { cn } from "@/lib/utils";

type NavEntry = {
  label: string;
  to: string;
  external?: boolean;
};

const NAV_LINKS: readonly NavEntry[] = [
  { label: "核心能力", to: "/#capabilities" },
  { label: "安全架构", to: "/#architecture" },
  { label: "开发者", to: "/#developers" },
  { label: "定价方案", to: "/pricing" },
  { label: "API 文档", to: DOCS_ZH_URL, external: true },
];

export function GitHubMark({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.27-.01-1.17-.02-2.12-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.35.78 1.05.78 2.12 0 1.53-.01 2.76-.01 3.14 0 .31.21.68.8.56A11.52 11.52 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

export function MarketingNavbar() {
  const location = useLocation();
  const { data: session } = authClient.useSession();
  const isAuthenticated = Boolean(session?.user);
  const [mobileOpen, setMobileOpen] = useState(false);

  const isActive = (entry: NavEntry) => {
    if (entry.external) return false;
    if (entry.to === "/pricing") return location.pathname === "/pricing";
    return false;
  };

  return (
    <header className="mp-glass-nav sticky top-0 z-50 w-full">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-6">
          <Link
            to="/"
            onClick={() => setMobileOpen(false)}
            className="flex shrink-0 items-center gap-2.5 text-sm font-semibold tracking-tight text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BrandMark className="size-8 rounded-[10px] shadow-sm" />
            <span className="text-[15px] font-semibold tracking-tight">
              ModalPlane<span className="text-accent">.</span>
            </span>
            <span className="hidden rounded-full border border-border bg-muted/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline-flex">
              Apache-2.0
            </span>
          </Link>

          <nav aria-label="主导航" className="hidden items-center gap-1 lg:flex">
            {NAV_LINKS.map((item) =>
              item.external ? (
                <a
                  key={item.to}
                  href={item.to}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                >
                  {item.label}
                  <ArrowUpRight className="size-3 opacity-70" />
                </a>
              ) : item.to.includes("#") ? (
                <a
                  key={item.to}
                  href={item.to}
                  className="rounded-full px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                >
                  {item.label}
                </a>
              ) : (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted/70 hover:text-foreground",
                    isActive(item) ? "bg-muted text-foreground" : "text-muted-foreground",
                  )}
                >
                  {item.label}
                </Link>
              ),
            )}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="访问 GitHub 仓库"
            className="hidden h-9 items-center gap-1.5 rounded-full border border-border bg-card/80 px-3 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted/60 sm:inline-flex"
          >
            <GitHubMark className="size-3.5" />
            <span>GitHub</span>
          </a>

          <ThemeToggle
            variant="circle-blur"
            start="top-right"
            className="grid size-9 shrink-0 place-items-center rounded-full border border-border bg-card/80 text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
            iconClassName="size-4"
          />

          {isAuthenticated ? (
            <Link
              to="/workspace"
              className="hidden h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 sm:inline-flex"
            >
              进入工作台
              <ArrowUpRight className="size-3.5" />
            </Link>
          ) : (
            <div className="hidden items-center gap-2 sm:flex">
              <Link
                to="/login"
                className="inline-flex h-9 items-center rounded-full px-3.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              >
                登录
              </Link>
              <Link
                to="/login"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90"
              >
                免费开始
                <ArrowUpRight className="size-3.5" />
              </Link>
            </div>
          )}

          <button
            type="button"
            aria-label={mobileOpen ? "关闭导航菜单" : "打开导航菜单"}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="grid size-9 place-items-center rounded-full border border-border bg-card/80 text-foreground transition-colors hover:bg-muted/70 lg:hidden"
          >
            {mobileOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
            className="overflow-hidden border-t border-border bg-background/95 backdrop-blur-xl lg:hidden"
          >
            <div className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-4 sm:px-6">
              {NAV_LINKS.map((item) =>
                item.external ? (
                  <a
                    key={item.to}
                    href={item.to}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setMobileOpen(false)}
                    className="flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium text-foreground hover:bg-muted/60"
                  >
                    <span>{item.label}</span>
                    <ArrowUpRight className="size-4 text-muted-foreground" />
                  </a>
                ) : item.to.includes("#") ? (
                  <a
                    key={item.to}
                    href={item.to}
                    onClick={() => setMobileOpen(false)}
                    className="rounded-xl px-3 py-2.5 text-sm font-medium text-foreground hover:bg-muted/60"
                  >
                    {item.label}
                  </a>
                ) : (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileOpen(false)}
                    className={cn(
                      "rounded-xl px-3 py-2.5 text-sm font-medium hover:bg-muted/60",
                      isActive(item) ? "bg-muted text-foreground" : "text-foreground",
                    )}
                  >
                    {item.label}
                  </Link>
                ),
              )}

              <div className="mt-2 flex flex-col gap-2 border-t border-border pt-3">
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-border bg-card text-xs font-medium text-foreground"
                >
                  <GitHubMark className="size-4" />
                  GitHub 开源仓库
                </a>
                {isAuthenticated ? (
                  <Link
                    to="/workspace"
                    onClick={() => setMobileOpen(false)}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-primary text-xs font-medium text-primary-foreground"
                  >
                    进入工作台
                    <ArrowUpRight className="size-3.5" />
                  </Link>
                ) : (
                  <Link
                    to="/login"
                    onClick={() => setMobileOpen(false)}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-primary text-xs font-medium text-primary-foreground"
                  >
                    登录 / 免费开始
                    <ArrowUpRight className="size-3.5" />
                  </Link>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="border-t border-border bg-muted/30">
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid gap-10 md:grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))]">
          <div className="space-y-4">
            <Link to="/" className="inline-flex items-center gap-2.5 text-foreground">
              <BrandMark className="size-8 rounded-[10px]" />
              <span className="text-base font-semibold tracking-tight">
                ModalPlane<span className="text-accent">.</span>
              </span>
            </Link>
            <p className="max-w-xs text-xs leading-6 text-muted-foreground">
              统一多模态内容理解与生成工作台。连接文本、文档、图像、音频与视频模型，基于 PostgreSQL
              + pg-boss 构建安全、可审计、可自托管的 AI 基础设施。
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-1 text-[10px] font-medium text-foreground/85">
                Apache-2.0 License
              </span>
              <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-1 text-[10px] font-medium text-muted-foreground">
                Open-Core · BYOK
              </span>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-foreground">产品</h3>
            <ul className="space-y-2.5 text-xs text-muted-foreground">
              <li>
                <Link to="/" className="transition-colors hover:text-foreground">
                  产品首页
                </Link>
              </li>
              <li>
                <Link to="/pricing" className="transition-colors hover:text-foreground">
                  版本与定价
                </Link>
              </li>
              <li>
                <Link to="/workspace" className="transition-colors hover:text-foreground">
                  多模态工作台
                </Link>
              </li>
              <li>
                <Link to="/login" className="transition-colors hover:text-foreground">
                  登录账户
                </Link>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-foreground">核心能力</h3>
            <ul className="space-y-2.5 text-xs text-muted-foreground">
              <li>
                <a href="/#capabilities" className="transition-colors hover:text-foreground">
                  文档解析与视觉理解
                </a>
              </li>
              <li>
                <a href="/#capabilities" className="transition-colors hover:text-foreground">
                  CosyVoice 3 / Breeze-TTS 2
                </a>
              </li>
              <li>
                <a href="/#capabilities" className="transition-colors hover:text-foreground">
                  FunASR 实时流式转写
                </a>
              </li>
              <li>
                <a href="/#architecture" className="transition-colors hover:text-foreground">
                  安全与隔离架构
                </a>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-foreground">开发者与开源</h3>
            <ul className="space-y-2.5 text-xs text-muted-foreground">
              <li>
                <a
                  href={DOCS_ZH_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                >
                  <BookOpen className="size-3.5" />
                  交互式 API 文档
                </a>
              </li>
              <li>
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                >
                  <GitHubMark className="size-3.5" />
                  GitHub 仓库
                </a>
              </li>
              <li>
                <a
                  href={GITHUB_RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-foreground"
                >
                  版本发布记录
                </a>
              </li>
              <li>
                <a
                  href={`${GITHUB_REPO_URL}/blob/main/CONTRIBUTING.md`}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-foreground"
                >
                  贡献指南与安全政策
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-border pt-6 text-[11px] text-muted-foreground">
          <p>© 2026 ModalPlane Contributors · 以 Apache-2.0 协议开源发布</p>
          <p>能力即数据 · 凭据服务端隔离 · 不含任何隐藏遥测</p>
        </div>
      </div>
    </footer>
  );
}
