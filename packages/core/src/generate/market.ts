/** F1 实时价格来源与候选报价校验。 */

import type { EvidenceGrade, SpecAuthority } from "../model/index.ts";

export type MarketPlatform = "jd" | "taobao" | "tmall" | "pdd" | "douyin";

export interface MarketSearchTarget {
  id: MarketPlatform | "smzdm";
  label: string;
  role: "direct" | "aggregator";
}

/** 用户要求的搜索顺序：直营/主站优先，最后才用聚合站找线索。 */
export const MARKET_SEARCH_TARGETS: readonly MarketSearchTarget[] = [
  { id: "jd", label: "京东", role: "direct" },
  { id: "taobao", label: "淘宝", role: "direct" },
  { id: "tmall", label: "天猫", role: "direct" },
  { id: "pdd", label: "拼多多", role: "direct" },
  { id: "douyin", label: "抖音商城", role: "direct" },
  { id: "smzdm", label: "什么值得买", role: "aggregator" },
] as const;

export const PRICE_MAX_AGE_HOURS = 24;

export interface MarketOfferSource {
  sourceId: string;
  sourceUrl: string;
  sourceQuote: string;
  authority: SpecAuthority;
  priceGrade: EvidenceGrade;
  platform: MarketPlatform;
  observedAt: string;
  /** 来源类型：工具抓取商品页（缺省）或用户自行确认。 */
  sourceKind?: "tool" | "user";
  /** 商品页标题；用户确认价可以没有。 */
  sourceTitle?: string;
  /** 工具抓取页面的内容哈希，用于回执绑定。 */
  contentHash?: string;
}

export interface MarketOfferValidation {
  offer: MarketOfferSource | null;
  reason: string | null;
}

const AUTHORITIES: readonly SpecAuthority[] = [
  "S1-official",
  "S2-curated",
  "S3-aggregator",
  "unknown",
];
const PRICE_GRADES: readonly EvidenceGrade[] = ["E1", "E2", "E3"];
const SEARCH_HOST_RE =
  /(^|\.)(bing\.com|google\.[a-z.]+|baidu\.com|sogou\.com|so\.com|sm\.cn|search\.jd\.com)\//i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function platformMatchesUrl(platform: MarketPlatform, hostname: string): boolean {
  const host = hostname.toLowerCase();
  switch (platform) {
    case "jd":
      return host === "jd.com" || host.endsWith(".jd.com") || host.endsWith(".3.cn");
    case "taobao":
      return host === "taobao.com" || host.endsWith(".taobao.com");
    case "tmall":
      return host === "tmall.com" || host.endsWith(".tmall.com");
    case "pdd":
      return (
        host === "pinduoduo.com" ||
        host.endsWith(".pinduoduo.com") ||
        host === "yangkeduo.com" ||
        host.endsWith(".yangkeduo.com")
      );
    case "douyin":
      return (
        host === "douyin.com" ||
        host.endsWith(".douyin.com") ||
        host === "jinritemai.com" ||
        host.endsWith(".jinritemai.com")
      );
  }
}

function searchPath(url: URL): boolean {
  const path = url.pathname.toLowerCase();
  const query = url.search.toLowerCase();
  return (
    /\/(?:search|s|list|category| rank|top|paihang|compare|duibi)(?:\/|$)/.test(path) ||
    /(?:^|[?&])(?:q|keyword|key|search|query)=/.test(query)
  );
}

/** 电商商品详情页路径校验：只有具体商品页才能作为成交价。 */
export function isProductDetailUrl(platform: MarketPlatform, url: URL): boolean {
  if (searchPath(url)) return false;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  const params = url.searchParams;
  switch (platform) {
    case "jd":
      return (
        (host === "item.jd.com" || host === "item.m.jd.com" || host.endsWith(".jd.com")) &&
        (/^\/\d+\.html$/.test(path) || /^\/product\/\d+\.html$/.test(path))
      );
    case "taobao":
    case "tmall":
      return path.includes("item.htm") && /^\d+$/.test(params.get("id") ?? "");
    case "pdd":
      return (
        path.includes("goods") &&
        /^\d+$/.test(params.get("goods_id") ?? params.get("goodsId") ?? "")
      );
    case "douyin":
      return (
        (path.includes("product") || path.includes("goods") || path.includes("item")) &&
        /^\d+$/.test(params.get("id") ?? params.get("product_id") ?? "")
      );
  }
}

const FORBIDDEN_PAGE_HOST_RE =
  /(^|\.)(tieba\.baidu\.com|weibo\.com|zhihu\.com|bbs\.[a-z0-9.-]+|forum\.[a-z0-9.-]+|club\.[a-z0-9.-]+)$/i;
const FORBIDDEN_PAGE_PATH_RE =
  /\/(?:builder|build|config|configurator|zhuangji|diy|rank|ranking|top|paihang|list|compare|duibi|search)(?:\/|$)/i;
const LOOPBACK_HOST_RE =
  /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|.*\.localhost|.*\.local|.*\.internal)$/i;
const PRIVATE_IPV4_RE =
  /^(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

interface ForbiddenPageLabels {
  privateLabel: string;
  sourceLabel: string;
}

const PRICE_PAGE_LABELS: ForbiddenPageLabels = {
  privateLabel: "价格回执",
  sourceLabel: "行情",
};

const SPEC_PAGE_LABELS: ForbiddenPageLabels = {
  privateLabel: "规格回执",
  sourceLabel: "规格",
};

/**
 * 证据内容页硬禁：配置器/装机单、排行榜/横评、搜索页、论坛/贴吧/评论区。
 * 页面标题/正文的“多型号”判断由 verify 工具解析后完成。
 */
export function forbiddenSourcePageReason(
  rawUrl: string,
  labels: ForbiddenPageLabels,
): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "sourceUrl 不是合法 URL";
  }
  if (!/^https?:$/.test(url.protocol)) return "sourceUrl 必须是 http(s)";
  if (LOOPBACK_HOST_RE.test(url.hostname) || PRIVATE_IPV4_RE.test(url.hostname)) {
    return `sourceUrl 不能是本机/内网地址；${labels.privateLabel}只接受公开页面`;
  }
  if (SEARCH_HOST_RE.test(rawUrl.replace(/^https?:\/\//i, ""))) {
    return "sourceUrl 不能是搜索结果页";
  }
  if (FORBIDDEN_PAGE_HOST_RE.test(url.hostname)) {
    return `sourceUrl 是论坛/贴吧/问答页，不能作为${labels.sourceLabel}来源`;
  }
  if (FORBIDDEN_PAGE_PATH_RE.test(url.pathname)) {
    return `sourceUrl 是配置器/装机单/排行榜/横评/搜索页，不能作为${labels.sourceLabel}来源`;
  }
  if (url.hostname.toLowerCase() === "zj.zol.com.cn") {
    return `ZOL 装机配置器不能作为${labels.sourceLabel}来源`;
  }
  if (searchPath(url)) return `sourceUrl 是搜索/列表页，不能作为${labels.sourceLabel}来源`;
  return null;
}

export function forbiddenPricePageReason(rawUrl: string): string | null {
  return forbiddenSourcePageReason(rawUrl, PRICE_PAGE_LABELS);
}

export function forbiddenSpecPageReason(rawUrl: string): string | null {
  return forbiddenSourcePageReason(rawUrl, SPEC_PAGE_LABELS);
}

/** 从逐字引用中抽出人民币金额（分）。只认 ¥/￥/元/块 等明确货币标记。 */
export function extractCnyCents(text: string): number[] {
  const values: number[] = [];
  const add = (raw: string): void => {
    const parsed = Number.parseFloat(raw.replace(/,/g, ""));
    if (Number.isFinite(parsed) && parsed > 0) values.push(Math.round(parsed * 100));
  };
  const marked =
    /(?:[¥￥]\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:元|块))/g;
  for (const match of text.matchAll(marked)) add(match[1] ?? match[2]);
  const range = /([0-9][0-9,]*)\s*[-–~至]\s*([0-9][0-9,]*)\s*(?:元|块)/g;
  for (const match of text.matchAll(range)) {
    add(match[1]);
    add(match[2]);
  }
  return values;
}

export function isMarketPlatform(value: unknown): value is MarketPlatform {
  return (
    value === "jd" ||
    value === "taobao" ||
    value === "tmall" ||
    value === "pdd" ||
    value === "douyin"
  );
}

/**
 * 实时成交价候选闸。
 *
 * 聚合站/媒体/评测页不能作为最终价格；只接受五个明确电商平台的商品内容页，
 * 且报价采集时间距离本次生成不超过 24 小时。
 */
export function validateMarketOffer(
  input: unknown,
  now: string,
  expectedPriceCents?: number,
): MarketOfferValidation {
  if (!isRecord(input)) return { offer: null, reason: "缺少具体电商商品页报价证据 offer" };
  if (typeof input.sourceId !== "string" || input.sourceId.trim() === "") {
    return { offer: null, reason: "offer.sourceId 必须是非空字符串" };
  }
  if (typeof input.platform !== "string" || !isMarketPlatform(input.platform)) {
    return {
      offer: null,
      reason: "offer.platform 必须是京东/淘宝/天猫/拼多多/抖音商城之一；聚合站不能作为最终成交价",
    };
  }
  if (typeof input.sourceUrl !== "string" || !/^https?:\/\//i.test(input.sourceUrl)) {
    return { offer: null, reason: "offer.sourceUrl 必须是 http(s) 商品详情页" };
  }
  let hostname: string;
  try {
    hostname = new URL(input.sourceUrl).hostname;
  } catch {
    return { offer: null, reason: "offer.sourceUrl 不是合法 URL" };
  }
  if (SEARCH_HOST_RE.test(input.sourceUrl.replace(/^https?:\/\//i, ""))) {
    return { offer: null, reason: "offer.sourceUrl 不能是搜索结果页" };
  }
  if (!platformMatchesUrl(input.platform, hostname)) {
    return {
      offer: null,
      reason: `offer.sourceUrl 域名 ${hostname} 与平台 ${input.platform} 不一致`,
    };
  }
  let url: URL;
  try {
    url = new URL(input.sourceUrl);
  } catch {
    return { offer: null, reason: "offer.sourceUrl 不是合法 URL" };
  }
  if (!isProductDetailUrl(input.platform, url)) {
    return {
      offer: null,
      reason: "offer.sourceUrl 必须是具体商品详情页（不能是搜索页、店铺页、分类页或短链）",
    };
  }
  if (typeof input.sourceQuote !== "string" || input.sourceQuote.trim().length < 4) {
    return { offer: null, reason: "offer.sourceQuote 必须是页面上逐字可核对的价格引用" };
  }
  if (!/(?:[¥￥]\s*\d|\d+(?:\.\d+)?\s*(?:元|块))/.test(input.sourceQuote)) {
    return { offer: null, reason: "offer.sourceQuote 必须包含页面上的明确价格数字" };
  }
  if (expectedPriceCents !== undefined) {
    const quoted = extractCnyCents(input.sourceQuote);
    if (!quoted.includes(expectedPriceCents)) {
      return {
        offer: null,
        reason: `offer.priceCents ${expectedPriceCents} 分与逐字引用中的金额不一致`,
      };
    }
  }
  if (!AUTHORITIES.includes(input.authority as SpecAuthority)) {
    return { offer: null, reason: `offer.authority 非法：${String(input.authority)}` };
  }
  if (input.authority !== "S1-official" && input.authority !== "S2-curated") {
    return {
      offer: null,
      reason: "成交价候选只接受 S1-official / S2-curated；S3/unknown 只能作搜索线索",
    };
  }
  if (!PRICE_GRADES.includes(input.priceGrade as EvidenceGrade)) {
    return { offer: null, reason: `offer.priceGrade 非法：${String(input.priceGrade)}` };
  }
  if (typeof input.observedAt !== "string" || Number.isNaN(Date.parse(input.observedAt))) {
    return { offer: null, reason: "offer.observedAt 必须是合法 ISO 8601 时间" };
  }
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) return { offer: null, reason: "生成时间无效，无法校验价格时效" };
  const ageHours = (nowMs - Date.parse(input.observedAt)) / 3_600_000;
  if (ageHours < -0.1) return { offer: null, reason: "offer.observedAt 不能晚于当前时间" };
  if (ageHours > PRICE_MAX_AGE_HOURS) {
    return {
      offer: null,
      reason: `报价已超过 ${PRICE_MAX_AGE_HOURS} 小时，不是实时价格；请重新打开商品页采集`,
    };
  }
  return {
    offer: {
      sourceId: input.sourceId,
      sourceUrl: input.sourceUrl,
      sourceQuote: input.sourceQuote,
      authority: input.authority as SpecAuthority,
      priceGrade: input.priceGrade as EvidenceGrade,
      platform: input.platform,
      observedAt: input.observedAt,
      sourceKind: "tool",
    },
    reason: null,
  };
}

/**
 * 用户确认价：用户自己查到的商品页价格，属于用户提供证据。
 *
 * 不强制二次抓页，但必须有平台商品链接、到手价和确认时间；报告必须标
 * “用户确认/用户提供”，不得写成“页面已核实”。缺少商品链接仍视为未确认。
 */
export function validateUserConfirmedOffer(input: unknown, now: string): MarketOfferValidation {
  if (!isRecord(input)) return { offer: null, reason: "缺少用户确认价 offer" };
  if (input.userConfirmed !== true) {
    return { offer: null, reason: "用户确认价必须显式标记 offer.userConfirmed=true" };
  }
  if (typeof input.platform !== "string" || !isMarketPlatform(input.platform)) {
    return { offer: null, reason: "用户确认价必须填写京东/淘宝/天猫/拼多多/抖音商城平台" };
  }
  if (typeof input.sourceUrl !== "string" || !/^https?:\/\//i.test(input.sourceUrl)) {
    return { offer: null, reason: "用户确认价必须带商品链接" };
  }
  let url: URL;
  try {
    url = new URL(input.sourceUrl);
  } catch {
    return { offer: null, reason: "用户确认价的商品链接不是合法 URL" };
  }
  if (!platformMatchesUrl(input.platform, url.hostname)) {
    return {
      offer: null,
      reason: `用户确认价链接域名 ${url.hostname} 与平台 ${input.platform} 不一致`,
    };
  }
  if (!isProductDetailUrl(input.platform, url)) {
    return { offer: null, reason: "用户确认价必须是具体商品详情页，不能是搜索页或分类页" };
  }
  if (typeof input.observedAt !== "string" || Number.isNaN(Date.parse(input.observedAt))) {
    return { offer: null, reason: "用户确认价必须带确认时间 offer.observedAt" };
  }
  const nowMs = Date.parse(now);
  const ageHours = (nowMs - Date.parse(input.observedAt)) / 3_600_000;
  if (ageHours < -0.1) return { offer: null, reason: "用户确认时间不能晚于当前时间" };
  if (ageHours > PRICE_MAX_AGE_HOURS) {
    return {
      offer: null,
      reason: `用户确认价已超过 ${PRICE_MAX_AGE_HOURS} 小时；请重新确认当前到手价`,
    };
  }
  return {
    offer: {
      sourceId:
        typeof input.sourceId === "string" && input.sourceId.trim() !== ""
          ? input.sourceId
          : "user-confirmed",
      sourceUrl: input.sourceUrl,
      sourceQuote:
        typeof input.sourceQuote === "string" && input.sourceQuote.trim() !== ""
          ? input.sourceQuote
          : "用户确认价（用户未提供页面逐字引用）",
      authority: "unknown",
      priceGrade: "E2",
      platform: input.platform,
      observedAt: input.observedAt,
      sourceKind: "user",
    },
    reason: null,
  };
}
