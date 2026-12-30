import { ArrowRight, ArrowUpRight, Building2, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { GitHubMark, MarketingFooter, MarketingNavbar } from "@/components/MarketingChrome.tsx";
import { TextShimmer } from "@/components/motion/text-shimmer";
import { PricingSection } from "@/components/PricingSection.tsx";
import { authClient } from "@/lib/auth.ts";
import { GITHUB_DISCUSSIONS_URL, GITHUB_REPO_URL } from "@/lib/pricing.ts";

export function Pricing() {
  const { data: session } = authClient.useSession();
  const isAuthenticated = Boolean(session?.user);

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <MarketingNavbar />

      <main id="main-content">
        <section className="mp-hero-mesh relative overflow-hidden pt-16 pb-12 sm:pt-20 sm:pb-16">
          <div aria-hidden="true" className="mp-grid-fade pointer-events-none absolute inset-0" />
          <div className="relative mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8">
            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-border bg-card/80 px-3.5 py-1.5 text-[11px] font-medium shadow-sm backdrop-blur">
              <ShieldCheck className="size-3.5 text-accent" />
              <TextShimmer duration={3.2}>Open-Core 透明定价 · BYOK 模型调用零加价</TextShimmer>
            </div>
            <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
              灵活适配从个人开发者到
              <span className="mp-text-gradient">企业级私有化集群</span>
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-sm leading-7 text-muted-foreground sm:text-base">
              开源社区版以 Apache-2.0
              协议永久免费商用。当团队需要托管高可用控制面、更高流式并发或全离线 VPC 交付与专属 SLA
              时，可平滑升级至专业版或企业版。
            </p>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
          <PricingSection mode="full" isAuthenticated={isAuthenticated} />
        </section>

        {/* Enterprise Banner */}
        <section className="mx-auto max-w-7xl px-4 pb-24 sm:px-6 lg:px-8">
          <div className="mp-featured-card rounded-3xl border p-7 sm:p-10">
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_auto] lg:items-center">
              <div className="space-y-2.5">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.14em] text-accent uppercase">
                  <Building2 className="size-3" />
                  Enterprise & Private Cloud
                </div>
                <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                  需要离线私有化部署、S3 存储对接或定制适配器？
                </h2>
                <p className="max-w-2xl text-xs leading-6 text-muted-foreground sm:text-sm">
                  我们为金融、制造、政务与研发团队提供 PoC
                  架构评估、历史任务迁移辅导、安全审计支持与合同级 99.9% 可用性 SLA。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={GITHUB_DISCUSSIONS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <GitHubMark className="size-3.5" />
                  发起咨询与评估
                  <ArrowUpRight className="size-3.5" />
                </a>
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border bg-card px-5 text-xs font-medium text-foreground transition-colors hover:border-border-strong"
                >
                  查看开源仓库
                  <ArrowRight className="size-3.5" />
                </a>
                <Link
                  to={isAuthenticated ? "/workspace" : "/login"}
                  className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  {isAuthenticated ? "返回工作台" : "先免费试用"}
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  );
}
