export type BillingCycle = "monthly" | "yearly";
export type PlanTierId = "community" | "pro" | "enterprise";

export const GITHUB_REPO_URL = "https://github.com/asharca/ModalPlane";
export const GITHUB_DISCUSSIONS_URL = "https://github.com/asharca/ModalPlane/issues";
export const GITHUB_RELEASES_URL = "https://github.com/asharca/ModalPlane/releases";
export const DOCS_ZH_URL = "/docs?lang=zh";

export const PRO_INCLUDED_SEATS = 5;
export const PRO_EXTRA_SEAT_MONTHLY = 39;
export const PRO_EXTRA_SEAT_YEARLY_MONTHLY = 31;

export type PricingTier = {
  id: PlanTierId;
  name: string;
  englishName: string;
  badge: string;
  tagline: string;
  monthlyPrice: number | null;
  yearlyMonthlyPrice: number | null;
  yearlyTotal: number | null;
  yearlySavings: number | null;
  priceLabel?: string;
  priceSuffix?: string;
  note: string;
  featured?: boolean;
  ctaLabel: string;
  secondaryLabel?: string;
  secondaryHref?: string;
  featuresTitle: string;
  features: string[];
};

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: "community",
    name: "开源社区版",
    englishName: "Community",
    badge: "Apache-2.0 开源",
    tagline: "完整多模态核心能力，自有服务器永久免费部署，无席位或调用加价。",
    monthlyPrice: 0,
    yearlyMonthlyPrice: 0,
    yearlyTotal: 0,
    yearlySavings: 0,
    priceSuffix: "/ 永久免费",
    note: "支持商业使用、自由修改与自托管部署（BYOK 自带模型密钥）",
    ctaLabel: "免费开始自托管",
    secondaryLabel: "查看 GitHub 源码",
    secondaryHref: GITHUB_REPO_URL,
    featuresTitle: "包含完整核心平台：",
    features: [
      "15+ 多模态适配器（文本、文档、图像、音频、视频）",
      "PostgreSQL + pg-boss 原子任务队列与远端异步恢复",
      "CosyVoice 3 / Breeze-TTS 2 / FunASR 实时流式语音（SSE & WS）",
      "AES-256-GCM（AAD 绑定）凭据加密与私有 206 Range 存储",
      "Streamable HTTP MCP（12 工具）与 OpenAPI 3.1 文档",
      "Better Auth 会话、OIDC SSO 与独立管理员控制台",
      "Docker Compose / Coolify 一键部署与零依赖 Node CLI",
    ],
  },
  {
    id: "pro",
    name: "专业版",
    englishName: "Pro",
    badge: "最受欢迎",
    tagline: "面向成长型 AI 团队与高频创作者，开箱即用的托管算力与高并发配额。",
    monthlyPrice: 199,
    yearlyMonthlyPrice: 159,
    yearlyTotal: 1908,
    yearlySavings: 480,
    priceSuffix: "/ 月",
    note: "含 5 位团队成员席位，额外席位 ¥39/人/月（年付 ¥31/人/月）",
    featured: true,
    ctaLabel: "预约开通专业版",
    featuresTitle: "在社区版全部能力基础上，增加：",
    features: [
      "托管高可用控制面与自动备份，零运维升级",
      "更高并发上限：每用户 24 路活跃任务与实时语音流",
      "100 GB 私有媒体资产空间（单文件上限 500 MB）",
      "多协议上游网关聚合与模型健康自动巡检",
      "按成员/角色细粒度三级配额管理与无限配额策略",
      "API 密钥与 MCP 调用配额监控及用量导出",
      "8×5 中文技术支持与专属升级通道",
    ],
  },
  {
    id: "enterprise",
    name: "企业版",
    englishName: "Enterprise",
    badge: "私有化 & SLA",
    tagline: "为对数据主权、安全合规和大规模并发有严苛要求的组织定制交付。",
    monthlyPrice: null,
    yearlyMonthlyPrice: null,
    yearlyTotal: null,
    yearlySavings: null,
    priceLabel: "联系定制",
    note: "按集群规模、私有化交付范围与 SLA 等级年度签署",
    ctaLabel: "联系方案顾问",
    featuresTitle: "在专业版全部能力基础上，增加：",
    features: [
      "全离线 VPC / 专有云集群部署与高可用双活架构",
      "不限席位、不限资产数量与企业级对象存储（S3 兼容）对接",
      "GPU / 模型级全局并发调度队列与预算限额（规划交付）",
      "定制内部私有模型适配器与历史系统数据迁移协助",
      "安全审计日志、合规评审支持与专属架构师护航",
      "合同级 99.9% 可用性 SLA 与 7×24 应急响应",
    ],
  },
];

export type ComparisonCell = boolean | string;

export type ComparisonRow = {
  label: string;
  hint?: string;
  community: ComparisonCell;
  pro: ComparisonCell;
  enterprise: ComparisonCell;
};

export type ComparisonGroup = {
  id: string;
  title: string;
  rows: ComparisonRow[];
};

export const PRICING_COMPARISON_GROUPS: readonly ComparisonGroup[] = [
  {
    id: "multimodal",
    title: "多模态能力与引擎",
    rows: [
      {
        label: "文本 / 图像 / 音频 / 视频全模态统一工作台",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "OpenAI / Anthropic / Gemini 原生多协议适配器",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "MinerU v2 异步文档解析与内嵌图片自动入库",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "CosyVoice 3 / Breeze-TTS 2 / FunASR 实时流式语音",
        community: "自建节点并发",
        pro: "高并发优先调度",
        enterprise: "专属集群不限并发",
      },
      {
        label: "FFmpeg 隔离视频抽帧与异步视频生成恢复",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "定制专有模型适配器开发",
        community: "自行扩展",
        pro: "工单评估",
        enterprise: "专属团队交付",
      },
    ],
  },
  {
    id: "security",
    title: "安全、权限与治理",
    rows: [
      {
        label: "AES-256-GCM（AAD 绑定）凭据服务端加密",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "Better Auth 会话与 OIDC SSO 单点登录",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "个人端与独立管理后台（/admin/*）权限隔离",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "三级配额覆盖（单用户 > 全局默认 > 环境变量）",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "全离线 VPC 部署与合规安全评审协助",
        community: "自行部署",
        pro: false,
        enterprise: true,
      },
    ],
  },
  {
    id: "developer",
    title: "开发者与生态集成",
    rows: [
      {
        label: "OpenAPI 3.1 中英双语规范与 Scalar /docs",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "Streamable HTTP MCP 服务端（12 工具 + 2 资源）",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "预签名带外上传/下载 URL 与零依赖 Node CLI",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "OAuth 2.1（PKCE + DCR）网关分组自动导入",
        community: true,
        pro: true,
        enterprise: true,
      },
      {
        label: "单账号活跃任务 / 并发流配额",
        community: "默认 6（可自调）",
        pro: "24 路托管并发",
        enterprise: "按需定制 / 不限",
      },
      {
        label: "私有媒体资产存储空间",
        community: "受自有磁盘限制",
        pro: "100 GB 起",
        enterprise: "不限（支持 S3 扩展）",
      },
    ],
  },
  {
    id: "deployment",
    title: "部署方式与服务支持",
    rows: [
      {
        label: "开源协议与商用授权",
        community: "Apache-2.0",
        pro: "托管商业许可",
        enterprise: "企业定制协议",
      },
      {
        label: "部署形态",
        community: "Docker / 自托管",
        pro: "全托管 SaaS / 专属实例",
        enterprise: "专有云 / 离线集群",
      },
      {
        label: "技术支持与响应 SLA",
        community: "GitHub 社区",
        pro: "8×5 优先响应",
        enterprise: "7×24 + 99.9% SLA",
      },
    ],
  },
];

export type FaqEntry = {
  id: string;
  question: string;
  answer: string;
};

export const PRICING_FAQ: readonly FaqEntry[] = [
  {
    id: "apache-commercial",
    question: "开源社区版（Apache-2.0）可以用于商业项目吗？",
    answer:
      "可以。ModalPlane 采用商业友好的 Apache-2.0 协议开源，你可以免费在企业内部或商业产品中自托管、二次开发和集成，只需保留原始版权声明与协议文件。",
  },
  {
    id: "byok-no-markup",
    question: "模型推理 API 费用怎么计算？会有加价吗？",
    answer:
      "ModalPlane 定位为统一多模态工作台与编排控制面，采用 BYOK（Bring Your Own Key）模式。无论社区版还是专业版，接入你自己的 OpenAI、Anthropic、Gemini 或本地部署的 MinerU / CosyVoice / FunASR 服务时均不加收模型 Token 差价。",
  },
  {
    id: "upgrade-path",
    question: "从社区开源版升级到专业版或企业版需要重构吗？",
    answer:
      "不需要。三档版本共享同一套任务状态机、PostgreSQL 表结构、API v1 与 MCP 协议契约。迁移时可直接保留既有模型部署配置、任务历史和私有资产引用。",
  },
  {
    id: "credentials-security",
    question: "上游服务地址和 API 密钥如何保证安全？",
    answer:
      "所有上游连接地址和密钥均保存在服务端，数据库中使用由 BETTER_AUTH_SECRET 派生的 AES-256-GCM 密钥加密（绑定 connectionId 作为 AAD）。对外公开的 /api/v1/models 响应与浏览器前端永远不包含任何上游地址、环境变量名或密钥明文。",
  },
  {
    id: "self-host-requirements",
    question: "自托管社区版需要什么运行环境？",
    answer:
      "推荐通过 Docker Compose 或 Coolify 一键部署（内置 PostgreSQL 17 与 ffmpeg 视频抽帧支持）。本地源码开发需要 Node.js 22.12+（推荐 24）、pnpm 10.32.1 与 PostgreSQL，无需 Redis 或独立消息中间件。",
  },
  {
    id: "enterprise-custom",
    question: "专业版和企业版目前如何开通？会在线扣款吗？",
    answer:
      "本页面仅用于方案评估、席位成本测算与咨询摘要生成，不会直接发起任何在线扣款。点击“预约开通”或“联系方案顾问”后，可一键复制你的配置摘要并通过商务或 GitHub 渠道联系我们安排开通或私有化评估。",
  },
];

export function estimateProPricing(billing: BillingCycle, seats: number) {
  const safeSeats = Math.max(PRO_INCLUDED_SEATS, Math.min(200, Math.round(seats)));
  const extraSeats = Math.max(0, safeSeats - PRO_INCLUDED_SEATS);
  const baseMonthly = billing === "yearly" ? 159 : 199;
  const extraMonthly =
    extraSeats * (billing === "yearly" ? PRO_EXTRA_SEAT_YEARLY_MONTHLY : PRO_EXTRA_SEAT_MONTHLY);
  const monthlyEquivalent = baseMonthly + extraMonthly;
  const annualTotal = monthlyEquivalent * 12;
  const regularAnnualTotal = (199 + extraSeats * PRO_EXTRA_SEAT_MONTHLY) * 12;
  const annualSavings = billing === "yearly" ? regularAnnualTotal - annualTotal : 0;
  return {
    seats: safeSeats,
    extraSeats,
    baseMonthly,
    extraMonthly,
    monthlyEquivalent,
    annualTotal,
    annualSavings,
  };
}
