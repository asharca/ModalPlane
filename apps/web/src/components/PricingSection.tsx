import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  Check,
  Copy,
  Minus,
  Plus,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { GitHubMark } from "@/components/MarketingChrome.tsx";
import { BouncyAccordion } from "@/components/motion/bouncy-accordion";
import { Button, MetallicButton } from "@/components/motion/button";
import { DigitSwap } from "@/components/motion/digit-swap";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { NumberTicker } from "@/components/motion/number-ticker";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { EASE_OUT } from "@/lib/ease";
import {
  type BillingCycle,
  type ComparisonCell,
  estimateProPricing,
  GITHUB_DISCUSSIONS_URL,
  GITHUB_REPO_URL,
  PRICING_COMPARISON_GROUPS,
  PRICING_FAQ,
  PRICING_TIERS,
  PRO_INCLUDED_SEATS,
  type PricingTier,
} from "@/lib/pricing.ts";
import { useToast } from "@/lib/toast.tsx";
import { cn } from "@/lib/utils";

function formatCny(amount: number) {
  return `¥${amount.toLocaleString("zh-CN")}`;
}

function ComparisonValue({ value, highlight }: { value: ComparisonCell; highlight?: boolean }) {
  if (value === true) {
    return (
      <span
        className={cn(
          "inline-flex size-6 items-center justify-center rounded-full",
          highlight ? "bg-accent/15 text-accent" : "bg-emerald-500/12 text-emerald-500",
        )}
      >
        <Check className="size-3.5" strokeWidth={2.5} aria-hidden="true" />
        <span className="sr-only">支持</span>
      </span>
    );
  }
  if (value === false) {
    return (
      <span className="inline-flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground/60">
        <Minus className="size-3.5" aria-hidden="true" />
        <span className="sr-only">不支持</span>
      </span>
    );
  }
  return (
    <span
      className={cn("text-xs font-medium", highlight ? "text-foreground" : "text-muted-foreground")}
    >
      {value}
    </span>
  );
}

export function PricingSection({
  mode = "compact",
  isAuthenticated = false,
}: {
  mode?: "compact" | "full";
  isAuthenticated?: boolean;
}) {
  const toast = useToast();
  const [billing, setBilling] = useState<BillingCycle>("yearly");
  const [seats, setSeats] = useState<number>(PRO_INCLUDED_SEATS);
  const [inquiryTier, setInquiryTier] = useState<PricingTier | null>(null);
  const [orgName, setOrgName] = useState("");
  const [notes, setNotes] = useState("");
  const [copied, setCopied] = useState(false);

  const estimate = useMemo(() => estimateProPricing(billing, seats), [billing, seats]);

  const faqItems = useMemo(
    () =>
      PRICING_FAQ.map((entry) => ({
        id: entry.id,
        title: entry.question,
        description: entry.answer,
      })),
    [],
  );

  const copySummary = async () => {
    if (!inquiryTier) return;
    const isPro = inquiryTier.id === "pro";
    const lines = [
      `ModalPlane 商业方案咨询摘要`,
      `- 目标方案：${inquiryTier.name}（${inquiryTier.englishName}）`,
      `- 计费周期：${billing === "yearly" ? "按年付费（省 20%）" : "按月付费"}`,
      `- 预计团队人数：${estimate.seats} 人`,
      ...(isPro
        ? [
            `- 预估月均费用：${formatCny(estimate.monthlyEquivalent)}/月（含 ${PRO_INCLUDED_SEATS} 基础席位 + ${estimate.extraSeats} 扩展席位）`,
            ...(billing === "yearly"
              ? [
                  `- 预估年度总额：${formatCny(estimate.annualTotal)}/年（较月付省 ${formatCny(estimate.annualSavings)}）`,
                ]
              : []),
          ]
        : [`- 费用说明：按集群规模、离线私有化范围与 SLA 等级定制报价`]),
      ...(orgName.trim() ? [`- 组织 / 团队：${orgName.trim()}`] : []),
      ...(notes.trim() ? [`- 补充需求：${notes.trim()}`] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
      toast.success("已复制方案咨询摘要", "可直接发送给商务顾问或附在 GitHub 咨询中。");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("复制失败", "浏览器未授予剪贴板权限，请手动选中复制。");
    }
  };

  return (
    <div className="space-y-14">
      {/* Billing Toggle */}
      <div className="flex flex-col items-center gap-4 text-center">
        <Tabs
          value={billing}
          onValueChange={(value) => setBilling(value === "monthly" ? "monthly" : "yearly")}
          variant="pill"
        >
          <TabsList aria-label="选择计费周期" className="border border-border bg-muted/60 p-1">
            <TabsTrigger value="monthly" className="px-4 text-xs font-medium">
              按月付费
            </TabsTrigger>
            <TabsTrigger value="yearly" className="px-4 text-xs font-medium">
              <span className="flex items-center gap-2">
                按年付费
                <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">
                  省 20%
                </span>
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <p className="text-xs text-muted-foreground">
          {billing === "yearly"
            ? "专业版按年结算 ¥1,908 / 年，立省 ¥480；所有档位均支持 BYOK 自带模型密钥零加价。"
            : "灵活按月订阅，随时升级或导出配置迁移至自托管开源社区版。"}
        </p>
      </div>

      {/* Pricing Cards */}
      <div className="grid gap-5 lg:grid-cols-3 lg:items-stretch">
        {PRICING_TIERS.map((tier, index) => {
          const isPro = tier.featured;
          const isFree = tier.monthlyPrice === 0;
          const isCustom = tier.monthlyPrice === null;
          const displayPrice = billing === "yearly" ? tier.yearlyMonthlyPrice : tier.monthlyPrice;

          return (
            <motion.article
              key={tier.id}
              initial={{ opacity: 0, y: 18 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: index * 0.06, ease: EASE_OUT }}
              className={cn(
                "flex flex-col rounded-3xl border p-6 sm:p-7",
                isPro ? "mp-featured-card lg:-my-2 lg:py-9" : "mp-surface-elevated",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-lg font-semibold tracking-tight text-foreground">
                    {tier.name}
                  </h3>
                  <p className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                    {tier.englishName}
                  </p>
                </div>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[10px] font-semibold",
                    isPro
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : isFree
                        ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                        : "border border-border bg-muted text-foreground/85",
                  )}
                >
                  {tier.badge}
                </span>
              </div>

              <p className="mt-4 min-h-10 text-xs leading-5 text-muted-foreground">
                {tier.tagline}
              </p>

              <div className="mt-6 border-y border-border/80 py-5">
                {isCustom ? (
                  <div className="flex h-12 items-baseline gap-2">
                    <span className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
                      {tier.priceLabel}
                    </span>
                  </div>
                ) : (
                  <div className="flex h-12 items-baseline gap-1.5">
                    <span className="text-xl font-semibold text-foreground">¥</span>
                    <DigitSwap
                      value={displayPrice ?? 0}
                      className="text-4xl font-semibold tracking-tight text-foreground tabular-nums sm:text-[2.75rem]"
                      glyphClassName="leading-none"
                    />
                    <span className="text-xs font-medium text-muted-foreground">
                      {tier.priceSuffix}
                    </span>
                    {!isFree && billing === "yearly" && (
                      <s className="ml-1.5 text-xs text-muted-foreground/80 tabular-nums">
                        ¥{tier.monthlyPrice}
                      </s>
                    )}
                  </div>
                )}
                <p className="mt-2 min-h-4 text-[11px] leading-4 text-muted-foreground">
                  {isPro && billing === "yearly"
                    ? `按年结算 ¥${tier.yearlyTotal?.toLocaleString("zh-CN")}/年（省 ¥${tier.yearlySavings}）· ${tier.note}`
                    : tier.note}
                </p>
              </div>

              <div className="mt-5 flex flex-col gap-2">
                {isFree ? (
                  <>
                    <Link
                      to={isAuthenticated ? "/workspace" : "/login"}
                      className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full border border-border bg-secondary text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted"
                    >
                      {isAuthenticated ? "进入工作台" : tier.ctaLabel}
                      <ArrowRight className="size-3.5" />
                    </Link>
                    <a
                      href={tier.secondaryHref ?? GITHUB_REPO_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 w-full items-center justify-center gap-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <GitHubMark className="size-3.5" />
                      {tier.secondaryLabel}
                      <ArrowUpRight className="size-3" />
                    </a>
                  </>
                ) : isPro ? (
                  <>
                    <MetallicButton
                      size="md"
                      className="h-10 w-full text-xs font-semibold"
                      onClick={() => {
                        setCopied(false);
                        setInquiryTier(tier);
                      }}
                    >
                      <Sparkles className="size-3.5 text-accent" />
                      {tier.ctaLabel}
                      <ArrowRight className="size-3.5" />
                    </MetallicButton>
                    <p className="text-center text-[10px] text-muted-foreground">
                      不会在线扣款 · 支持席位估算与咨询摘要复制
                    </p>
                  </>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      size="md"
                      className="h-10 w-full text-xs font-medium"
                      onClick={() => {
                        setCopied(false);
                        setInquiryTier(tier);
                      }}
                    >
                      <Building2 className="size-3.5" />
                      {tier.ctaLabel}
                      <ArrowRight className="size-3.5" />
                    </Button>
                    <p className="text-center text-[10px] text-muted-foreground">
                      支持私有化 PoC 评估与架构定制
                    </p>
                  </>
                )}
              </div>

              <div className="mt-6 flex-1 space-y-3 border-t border-border/70 pt-5">
                <p className="text-[11px] font-semibold text-foreground">{tier.featuresTitle}</p>
                <ul className="space-y-2.5">
                  {tier.features.map((feature) => (
                    <li
                      key={feature}
                      className="flex items-start gap-2.5 text-xs leading-5 text-muted-foreground"
                    >
                      <span
                        className={cn(
                          "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full",
                          isPro ? "bg-accent/15 text-accent" : "bg-emerald-500/12 text-emerald-500",
                        )}
                      >
                        <Check className="size-2.5" strokeWidth={2.8} />
                      </span>
                      <span className="text-foreground/85">{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </motion.article>
          );
        })}
      </div>

      {mode === "full" && (
        <>
          {/* Interactive Seat Estimator */}
          <section className="mp-surface-elevated rounded-3xl border p-6 sm:p-8">
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-center">
              <div className="space-y-4">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.14em] text-accent uppercase">
                  <Sparkles className="size-3" />
                  团队成本测算器
                </div>
                <h2 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                  估算你的专业版托管预算
                </h2>
                <p className="text-xs leading-6 text-muted-foreground sm:text-sm">
                  专业版默认包含 {PRO_INCLUDED_SEATS} 位成员席位；超出部分按
                  {billing === "yearly" ? " ¥31/人/月（年付）" : " ¥39/人/月（月付）"}
                  线性计费。选择自托管社区版则永久 ¥0。
                </p>

                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="seat-range" className="font-medium text-foreground">
                      预计团队成员数
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="减少一个席位"
                        disabled={seats <= PRO_INCLUDED_SEATS}
                        onClick={() => setSeats((s) => Math.max(PRO_INCLUDED_SEATS, s - 1))}
                        className="grid size-7 place-items-center rounded-full border border-border bg-background text-foreground transition-colors hover:bg-muted disabled:opacity-40"
                      >
                        <Minus className="size-3" />
                      </button>
                      <span className="min-w-12 text-center text-sm font-semibold text-foreground tabular-nums">
                        {seats} 人
                      </span>
                      <button
                        type="button"
                        aria-label="增加一个席位"
                        disabled={seats >= 100}
                        onClick={() => setSeats((s) => Math.min(100, s + 1))}
                        className="grid size-7 place-items-center rounded-full border border-border bg-background text-foreground transition-colors hover:bg-muted disabled:opacity-40"
                      >
                        <Plus className="size-3" />
                      </button>
                    </div>
                  </div>
                  <input
                    id="seat-range"
                    type="range"
                    min={PRO_INCLUDED_SEATS}
                    max={100}
                    value={seats}
                    onChange={(e) => setSeats(Number(e.target.value))}
                    className="h-2 w-full cursor-pointer appearance-none rounded-full bg-muted accent-[#00a9b5]"
                  />
                  <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
                    <span>{PRO_INCLUDED_SEATS} 人（基础含）</span>
                    <span>25 人</span>
                    <span>50 人</span>
                    <span>100 人</span>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-border bg-muted/40 p-5 sm:p-6">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>专业版 · {billing === "yearly" ? "按年付费" : "按月付费"}</span>
                  {estimate.annualSavings > 0 && (
                    <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
                      每年省 {formatCny(estimate.annualSavings)}
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-baseline gap-1.5">
                  <span className="text-lg font-semibold text-foreground">¥</span>
                  <NumberTicker
                    value={estimate.monthlyEquivalent}
                    startOnView={false}
                    locale
                    duration={0.5}
                    className="text-4xl font-semibold tracking-tight text-foreground tabular-nums"
                  />
                  <span className="text-xs text-muted-foreground">/ 月（折合）</span>
                </div>

                <dl className="mt-4 space-y-2 border-t border-border/70 pt-4 text-xs">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">
                      基础套餐（含 {PRO_INCLUDED_SEATS} 席位）
                    </dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {formatCny(estimate.baseMonthly)} / 月
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">扩展席位（{estimate.extraSeats} 人）</dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {formatCny(estimate.extraMonthly)} / 月
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3 border-t border-dashed border-border pt-2">
                    <dt className="font-medium text-foreground">年度预算参考</dt>
                    <dd className="font-semibold text-accent tabular-nums">
                      {formatCny(estimate.annualTotal)} / 年
                    </dd>
                  </div>
                </dl>

                <Button
                  className="mt-5 h-9 w-full text-xs"
                  onClick={() => {
                    const pro = PRICING_TIERS.find((t) => t.id === "pro");
                    if (pro) {
                      setCopied(false);
                      setInquiryTier(pro);
                    }
                  }}
                >
                  生成 {estimate.seats} 人咨询摘要
                  <ArrowRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </section>

          {/* Full Comparison Matrix */}
          <section className="space-y-5">
            <div className="text-center">
              <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
                Feature Matrix
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                完整功能对比矩阵
              </h2>
              <p className="mt-2 text-xs text-muted-foreground sm:text-sm">
                所有版本均基于同一套多模态协议内核，透明披露真实能力与商业交付边界。
              </p>
            </div>

            <div className="mp-surface-elevated overflow-hidden rounded-3xl border">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/45">
                      <th className="w-[42%] px-5 py-4 text-xs font-semibold text-foreground">
                        能力项
                      </th>
                      <th className="w-[19%] px-4 py-4 text-center">
                        <div className="text-xs font-semibold text-foreground">开源社区版</div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">¥0 / 永久</div>
                      </th>
                      <th className="w-[20%] bg-accent/8 px-4 py-4 text-center">
                        <div className="text-xs font-semibold text-accent">专业版 Pro</div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                          {billing === "yearly" ? "¥159/月" : "¥199/月"}
                        </div>
                      </th>
                      <th className="w-[19%] px-4 py-4 text-center">
                        <div className="text-xs font-semibold text-foreground">企业版</div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">联系定制</div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {PRICING_COMPARISON_GROUPS.map((group) => (
                      <Fragment key={group.id}>
                        <tr className="border-y border-border bg-muted/25">
                          <td
                            colSpan={4}
                            className="px-5 py-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
                          >
                            {group.title}
                          </td>
                        </tr>
                        {group.rows.map((row) => (
                          <tr
                            key={row.label}
                            className="border-b border-border/70 transition-colors hover:bg-muted/25"
                          >
                            <td className="px-5 py-3.5 text-xs text-foreground/90">{row.label}</td>
                            <td className="px-4 py-3.5 text-center">
                              <ComparisonValue value={row.community} />
                            </td>
                            <td className="bg-accent/5 px-4 py-3.5 text-center">
                              <ComparisonValue value={row.pro} highlight />
                            </td>
                            <td className="px-4 py-3.5 text-center">
                              <ComparisonValue value={row.enterprise} />
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* FAQ */}
          <section className="mx-auto max-w-3xl space-y-6">
            <div className="text-center">
              <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/8 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-accent uppercase">
                FAQ
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                常见问题解答
              </h2>
            </div>
            <BouncyAccordion items={faqItems} defaultValue={PRICING_FAQ[0].id} collapsible />
          </section>
        </>
      )}

      {/* Non-charging Plan Inquiry Modal */}
      <MorphingModal
        viewId={inquiryTier ? "plan-inquiry" : null}
        onClose={() => setInquiryTier(null)}
        placement="center"
        ariaLabel={inquiryTier ? `${inquiryTier.name} 方案咨询` : "方案咨询"}
        className="max-w-lg"
      >
        {inquiryTier && (
          <div data-view="plan-inquiry" className="space-y-5 p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent/10 px-2.5 py-0.5 text-[10px] font-semibold text-accent">
                  <ShieldCheck className="size-3" />
                  方案咨询 · 无在线扣款
                </div>
                <h2 className="mt-2 text-lg font-semibold text-foreground">
                  {inquiryTier.id === "pro" ? "预约开通专业版（Pro）" : "联系企业版方案顾问"}
                </h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  当前可立即免费自托管或登录体验工作台；托管专业版与企业私有化通过商务通道开通，不会在此页面产生扣款。
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setInquiryTier(null)}
                className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>

            {inquiryTier.id === "pro" && (
              <div className="space-y-3 rounded-2xl border border-border bg-muted/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">预计团队席位</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="减少席位"
                      disabled={seats <= PRO_INCLUDED_SEATS}
                      onClick={() => setSeats((s) => Math.max(PRO_INCLUDED_SEATS, s - 1))}
                      className="grid size-7 place-items-center rounded-full border border-border bg-card text-foreground disabled:opacity-40"
                    >
                      <Minus className="size-3" />
                    </button>
                    <span className="min-w-12 text-center text-xs font-semibold tabular-nums">
                      {seats} 人
                    </span>
                    <button
                      type="button"
                      aria-label="增加席位"
                      disabled={seats >= 100}
                      onClick={() => setSeats((s) => Math.min(100, s + 1))}
                      className="grid size-7 place-items-center rounded-full border border-border bg-card text-foreground disabled:opacity-40"
                    >
                      <Plus className="size-3" />
                    </button>
                  </div>
                </div>
                <div className="flex items-baseline justify-between border-t border-border/70 pt-3">
                  <span className="text-xs text-muted-foreground">
                    {billing === "yearly" ? "按年付费预估折合" : "按月付费预估"}
                  </span>
                  <span className="flex items-baseline gap-1 font-semibold text-foreground tabular-nums">
                    <span>¥</span>
                    <NumberTicker
                      value={estimate.monthlyEquivalent}
                      startOnView={false}
                      locale
                      duration={0.35}
                      className="text-2xl font-semibold"
                    />
                    <span className="text-xs font-normal text-muted-foreground">/ 月</span>
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="inquiry-org"
                  className="mb-1.5 block text-xs font-medium text-foreground"
                >
                  组织 / 团队名称（可选，用于生成摘要）
                </label>
                <input
                  id="inquiry-org"
                  type="text"
                  maxLength={80}
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="例如：星海研发团队"
                  className="h-9 w-full rounded-xl border border-border bg-background px-3 text-xs text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-ring/20"
                />
              </div>
              <div>
                <label
                  htmlFor="inquiry-notes"
                  className="mb-1.5 block text-xs font-medium text-foreground"
                >
                  场景与部署需求（可选）
                </label>
                <textarea
                  id="inquiry-notes"
                  rows={2}
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="例如：需要 MinerU 文档解析、私有化 VPC 部署或流式语音并发扩容…"
                  className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs leading-5 text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-ring/20"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <Button className="h-10 w-full text-xs" onClick={() => void copySummary()}>
                {copied ? (
                  <>
                    <Check className="size-3.5" />
                    已复制咨询方案摘要
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" />
                    一键复制咨询方案摘要
                  </>
                )}
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Link
                  to={isAuthenticated ? "/workspace" : "/login"}
                  onClick={() => setInquiryTier(null)}
                  className="inline-flex h-9 items-center justify-center gap-1 rounded-full border border-border bg-card text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  {isAuthenticated ? "进入工作台" : "登录体验工作台"}
                </Link>
                <a
                  href={GITHUB_DISCUSSIONS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center justify-center gap-1 rounded-full border border-border bg-card text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <GitHubMark className="size-3.5" />
                  GitHub 联系
                  <ArrowUpRight className="size-3" />
                </a>
              </div>
            </div>
          </div>
        )}
      </MorphingModal>
    </div>
  );
}
