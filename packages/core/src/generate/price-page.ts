/**
 * 行情/商品页证据解析（契约 v1.13 / D5）。
 *
 * 只做确定性抽取：标题、页面日期、完整型号、独立价格必须能在**同一段连续原文**
 * 中定位；抽不到就拒绝，不补日期、不改引用。抓取与回执存储由插件层完成。
 */

import type { CoreCategory } from "../model/index.ts";
import {
  extractCnyCents,
  forbiddenPricePageReason,
  isProductDetailUrl,
  platformMatchesUrl,
  type MarketPlatform,
} from "./market.ts";

export interface PricePageMember {
  category: CoreCategory;
  brand: string;
  model: string;
}

export interface PricePageRequest {
  url: string;
  title: string | null;
  /** web_fetch 渲染后的 markdown 正文 */
  text: string;
  kind: "product" | "estimate";
  members: PricePageMember[];
  priceCents?: number;
  estimatedMinCents?: number;
  estimatedMaxCents?: number;
  now: string;
}

export interface PricePageEvidence {
  sourceTitle: string;
  sourceQuote: string;
  publishedAt: string;
  priceMinCents: number;
  priceMaxCents: number;
  platform: MarketPlatform | null;
}

export type PricePageParseResult =
  | { ok: true; evidence: PricePageEvidence }
  | { ok: false; reason: string };

const MULTI_MODEL_TITLE_RE =
  /(横评|对比|排行|排行榜|推荐|选购|装机|配置单|整机|总价|合计|\d+\s*款|十大|怎么选|哪个好)/;
const VS_RE = /(?:\bvs\b|对比|横评|对决)/i;
const DATE_RE =
  /(20\d{2})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})\s*日?/;
const SHORT_DATE_RE = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/;

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

/** 从 HTML `<title>` / `og:title` 抽页面标题；抽不到返回 null。 */
export function extractHtmlTitle(html: string | null | undefined): string | null {
  if (typeof html !== "string" || html.trim() === "") return null;
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (title) {
    const text = decodeEntities(title[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (text !== "") return text;
  }
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  if (og) {
    const text = decodeEntities(og[1]).replace(/\s+/g, " ").trim();
    if (text !== "") return text;
  }
  return null;
}

function compact(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function containsModel(text: string, model: string): boolean {
  const needle = compact(model);
  return needle !== "" && compact(text).includes(needle);
}

function inferPlatform(url: URL): MarketPlatform | null {
  const candidates: MarketPlatform[] = ["jd", "taobao", "tmall", "pdd", "douyin"];
  return candidates.find((platform) => platformMatchesUrl(platform, url.hostname)) ?? null;
}

function splitSegments(text: string): string[] {
  const segments: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    for (const piece of trimmed.split(/(?<=[。！？；;])\s*/)) {
      const segment = piece.trim();
      if (segment.length >= 6 && segment.length <= 1200) segments.push(segment);
    }
  }
  return segments;
}

interface ParsedDate {
  iso: string;
  year: number;
  month: number;
  day: number;
}

function parseDateFromSegment(segment: string, now: string): ParsedDate | null {
  const full = DATE_RE.exec(segment);
  if (full) {
    const year = Number(full[1]);
    const month = Number(full[2]);
    const day = Number(full[3]);
    return { iso: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00+08:00`, year, month, day };
  }
  const short = SHORT_DATE_RE.exec(segment);
  if (short) {
    const nowYear = Number(/^(\d{4})/.exec(now)?.[1] ?? "0");
    const month = Number(short[1]);
    const day = Number(short[2]);
    return {
      iso: `${nowYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00+08:00`,
      year: nowYear,
      month,
      day,
    };
  }
  return null;
}

function ageDays(now: string, iso: string): number {
  return (Date.parse(now) - Date.parse(iso)) / 86_400_000;
}

function titleLooksSingleModel(title: string, members: PricePageMember[]): boolean {
  if (MULTI_MODEL_TITLE_RE.test(title)) return false;
  if (members.some((member) => containsModel(title, member.model))) return true;
  return members.length > 1 && /(套装|套餐|板\s*U|板U)/i.test(title);
}

function findEvidenceSegment(
  text: string,
  members: PricePageMember[],
  predicate: (segment: string) => boolean,
): string | null {
  for (const segment of splitSegments(text)) {
    if (VS_RE.test(segment)) continue;
    if (!members.every((member) => containsModel(segment, member.model))) continue;
    if (predicate(segment)) return segment;
  }
  return null;
}

export function parsePricePage(request: PricePageRequest): PricePageParseResult {
  const reject = (reason: string): PricePageParseResult => ({ ok: false, reason });
  if (!Array.isArray(request.members) || request.members.length === 0) {
    return reject("verify_price 至少需要一个成员品牌型号");
  }
  if (request.members.some((member) => member.model.trim() === "")) {
    return reject("成员完整型号不能为空");
  }
  const urlReason = forbiddenPricePageReason(request.url);
  if (urlReason !== null) return reject(urlReason);
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return reject("url 不是合法 URL");
  }
  const title = typeof request.title === "string" ? request.title.trim() : "";
  if (title === "") return reject("抓取页面没有可见标题，无法证明是单型号页面");
  if (!titleLooksSingleModel(title, request.members)) {
    return reject("页面标题显示这是多型号/横评/配置单页面，不能作为单型号行情来源");
  }
  if (typeof request.text !== "string" || request.text.trim() === "") {
    return reject("抓取页面没有正文，不能签发价格回执");
  }
  const platform = inferPlatform(url);

  if (request.kind === "product") {
    if (platform === null || !isProductDetailUrl(platform, url)) {
      return reject("product 价格回执只接受京东/淘宝/天猫/拼多多/抖音的具体商品详情页");
    }
    if (
      typeof request.priceCents !== "number" ||
      !Number.isInteger(request.priceCents) ||
      request.priceCents <= 0
    ) {
      return reject("product 价格回执需要正整数 priceCents");
    }
    const segment = findEvidenceSegment(
      request.text,
      request.members,
      (candidate) => extractCnyCents(candidate).includes(request.priceCents!),
    );
    if (segment === null) {
      return reject("页面正文中找不到同时包含完整型号与目标价格的连续原文");
    }
    const parsedDate = parseDateFromSegment(segment, request.now);
    if (parsedDate === null) {
      return reject(
        "商品页正文中没有可见日期；不能用抓取时刻冒充页面发布时间，无法证明价格时效",
      );
    }
    const age = ageDays(request.now, parsedDate.iso);
    if (age < -0.1 || age > 1.5) {
      return reject(
        `商品页日期 ${parsedDate.iso.slice(0, 10)} 不在今天或昨天，超过 24 小时价格时效`,
      );
    }
    return {
      ok: true,
      evidence: {
        sourceTitle: title,
        sourceQuote: segment,
        publishedAt: parsedDate.iso,
        priceMinCents: request.priceCents,
        priceMaxCents: request.priceCents,
        platform,
      },
    };
  }

  if (
    typeof request.estimatedMinCents !== "number" ||
    typeof request.estimatedMaxCents !== "number" ||
    !Number.isInteger(request.estimatedMinCents) ||
    !Number.isInteger(request.estimatedMaxCents) ||
    request.estimatedMinCents <= 0 ||
    request.estimatedMinCents > request.estimatedMaxCents
  ) {
    return reject("estimate 价格回执需要正整数分，且 min ≤ max");
  }
  if (platform !== null && /(^|\.)(jd|taobao|tmall|pinduoduo|yangkeduo|douyin|jinritemai)\./i.test(url.hostname)) {
    if (!isProductDetailUrl(platform, url)) {
      return reject("电商链接必须是具体商品详情页，不能是搜索页/店铺页/分类页");
    }
  }
  const segment = findEvidenceSegment(request.text, request.members, (candidate) => {
    const prices = extractCnyCents(candidate);
    if (
      !prices.includes(request.estimatedMinCents!) ||
      !prices.includes(request.estimatedMaxCents!)
    ) {
      return false;
    }
    const date = parseDateFromSegment(candidate, request.now);
    if (date === null) return false;
    const age = ageDays(request.now, date.iso);
    return age >= -0.1 && age <= 7;
  });
  if (segment === null) {
    return reject(
      "页面正文中找不到同时包含完整型号、页面日期和价格区间的连续原文；无可见日期或价格不在同一段的候选一律拒绝",
    );
  }
  const parsedDate = parseDateFromSegment(segment, request.now);
  if (parsedDate === null) return reject("页面日期无法定位");
  return {
    ok: true,
    evidence: {
      sourceTitle: title,
      sourceQuote: segment,
      publishedAt: parsedDate.iso,
      priceMinCents: request.estimatedMinCents,
      priceMaxCents: request.estimatedMaxCents,
      platform,
    },
  };
}
