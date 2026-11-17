/**
 * 官网规格页证据解析。
 *
 * 抓取由插件层通过 DSH `web_fetch` 完成；本模块只做确定性校验：
 *  - URL 不是搜索页、论坛、配置器或内网地址；
 *  - 页面标题能定位到目标型号；
 *  - 每条引用确实出现在抓取正文中，并包含目标字段值；
 *  - 权威等级由 URL 域名推导，不接受模型自报。
 */

import type { CoreCategory, SpecAuthority } from "../model/index.ts";
import {
  canonicalizeSpecValue,
  normalizeQuoteText,
  sourceQuoteContainsValue,
  validateSpecFieldValue,
} from "./spec-observations.ts";
import { containsModelText, modelTokens, quoteAppearsInText } from "./text-match.ts";
import { forbiddenSpecPageReason } from "../generate/market.ts";

export interface SpecPageMember {
  category: CoreCategory;
  brand: string;
  /** 配置单原文；回执使用时必须与 BuildItem.rawText / 候选 rawText 完全一致。 */
  targetRawText: string;
  /** 用于绑定配置项的完整型号。 */
  model: string;
  /** 页面标题里的型号；省略时使用 model。 */
  pageModel?: string;
}

export interface SpecPageObservationRequest {
  field: string;
  value: string | number | boolean | string[] | number[];
  /** 页面正文中的连续原文；模型只可指认位置，不能改写。 */
  sourceQuote: string;
}

export interface SpecPageRequest {
  url: string;
  title: string | null;
  text: string;
  member: SpecPageMember;
  observations: SpecPageObservationRequest[];
}

export interface SpecPageEvidence {
  sourceTitle: string;
  sourceId: string;
  authority: SpecAuthority;
  observations: SpecPageObservationRequest[];
}

export type SpecPageParseResult =
  { ok: true; evidence: SpecPageEvidence } | { ok: false; reason: string };

const MULTI_MODEL_TITLE_RE =
  /(横评|对比|排行|排行榜|推荐|选购|装机|配置单|整机|总价|合计|\d+\s*款|十大|怎么选|哪个好)/;

const OFFICIAL_DOMAINS = [
  "amd.com",
  "intel.com",
  "nvidia.com",
  "asus.com",
  "msi.com",
  "gigabyte.com",
  "asrock.com",
  "colorful.cn",
  "sapphiretech.com",
  "powercolor.com",
  "zotac.com",
  "pny.com",
  "palit.com",
  "gainward.com",
  "galax.com",
  "inno3d.com",
  "xfxforce.com",
  "vastarmor.com",
  "jonsbo.com",
  "jonsplus.com",
  "sama.cn",
  "lian-li.com",
  "thermaltake.com",
  "coolermaster.com",
  "corsair.com",
  "seasonic.com",
  "super-flower.com",
  "fsp-group.com",
  "kingston.com",
  "crucial.com",
  "adata.com",
  "teamgroupinc.com",
  "lexar.com",
  "westerndigital.com",
  "seagate.com",
  "skhynix.com",
  "samsung.com",
  "thermalright.com",
  "noctua.at",
  "deepcool.com",
] as const;

const CURATED_DOMAINS = [
  "techpowerup.com",
  "notebookcheck.net",
  "tomshardware.com",
  "anandtech.com",
  "guru3d.com",
  "hardwareluxx.de",
  "igorslab.de",
] as const;

const AGGREGATOR_DOMAINS = [
  "zol.com.cn",
  "pconline.com.cn",
  "expreview.com",
  "ithome.com",
  "163.com",
  "sohu.com",
  "smzdm.com",
  "guangdiu.com",
] as const;

function hostMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/** 域名分类由代码决定；模型不能把聚合站声明成 S1。 */
export function inferSpecAuthority(url: URL): SpecAuthority {
  if (OFFICIAL_DOMAINS.some((domain) => hostMatches(url.hostname, domain))) {
    return "S1-official";
  }
  if (CURATED_DOMAINS.some((domain) => hostMatches(url.hostname, domain))) {
    return "S2-curated";
  }
  if (AGGREGATOR_DOMAINS.some((domain) => hostMatches(url.hostname, domain))) {
    return "S3-aggregator";
  }
  return "unknown";
}

function containsModel(text: string, model: string): boolean {
  return containsModelText(text, model);
}

function sharesModelEvidence(left: string, right: string): boolean {
  const leftTokens = new Set(modelTokens(left));
  const rightTokens = new Set(modelTokens(right));
  for (const token of leftTokens) {
    if (!rightTokens.has(token)) continue;
    if (token.length >= 3 || /^\d{3,}$/.test(token)) return true;
  }
  return false;
}

function pageContainsQuote(text: string, quote: string): boolean {
  return quoteAppearsInText(text, quote);
}

const FIELD_HINTS: Record<string, readonly string[]> = {
  lengthMm: ["尺寸", "长度", "mm"],
  heightMm: ["高度", "mm"],
  maxGpuLengthMm: ["显卡", "限长", "mm"],
  maxCoolerHeightMm: ["散热", "限高", "mm"],
  powerConnectors: ["供电", "pin", "接口"],
  connectors: ["接口", "pin", "供电"],
  vramGb: ["显存"],
  capacityGb: ["容量", "tb", "gb"],
  totalCapacityGb: ["容量", "gb"],
  tdpW: ["功耗", "tdp", "w"],
  wattageW: ["额定", "功率", "w"],
  pcieVersion: ["pcie", "版本"],
  interface: ["接口", "nvme", "sata", "pci"],
  efficiency: ["80plus", "金牌", "认证"],
  formFactor: ["板型", "matx", "atx", "itx"],
  chipset: ["芯片组", "chipset"],
  memorySlots: ["插槽", "dimm"],
  supportedFormFactors: ["主板支持", "板型"],
  supportedSockets: ["插槽", "socket"],
};

function pageHint(text: string, field: string): string {
  const keywords = FIELD_HINTS[field] ?? [field];
  const segments = text
    .split(/\r?\n|[。；;]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 4)
    .filter((segment) =>
      keywords.some((keyword) => normalizeQuoteText(segment).includes(normalizeQuoteText(keyword))),
    );
  return segments
    .slice(0, 2)
    .map((segment) => segment.slice(0, 160))
    .join(" | ");
}

export function parseSpecPage(request: SpecPageRequest): SpecPageParseResult {
  const reject = (reason: string): SpecPageParseResult => ({ ok: false, reason });
  const urlReason = forbiddenSpecPageReason(request.url);
  if (urlReason !== null) return reject(urlReason);

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return reject("url 不是合法 URL");
  }
  const title = typeof request.title === "string" ? request.title.trim() : "";
  if (title === "") return reject("抓取页面没有可见标题，无法证明规格页对应的产品");
  if (MULTI_MODEL_TITLE_RE.test(title)) {
    return reject("页面标题显示这是横评/配置单/多型号页面，不能作为单型号规格证据");
  }
  if (
    !request.member ||
    typeof request.member.brand !== "string" ||
    request.member.brand.trim() === "" ||
    typeof request.member.targetRawText !== "string" ||
    request.member.targetRawText.trim() === "" ||
    typeof request.member.model !== "string" ||
    request.member.model.trim() === ""
  ) {
    return reject("member 必须包含 category/brand/targetRawText/完整 model");
  }
  if (typeof request.text !== "string" || request.text.trim() === "") {
    return reject("页面没有可读正文，不能签发规格回执");
  }
  if (!Array.isArray(request.observations) || request.observations.length === 0) {
    return reject("observations 至少需要一条字段证据");
  }
  if (request.observations.length > 20) {
    return reject("一次规格回执最多校验 20 条字段");
  }

  const model = request.member.model.trim();
  const targetRawText = request.member.targetRawText.trim();
  const pageModel = request.member.pageModel?.trim() || model;
  if (!containsModel(targetRawText, model)) {
    return reject("member.model 必须能在 targetRawText 中定位");
  }
  if (!sharesModelEvidence(model, pageModel)) {
    return reject("pageModel 与配置项 model 没有任何型号级共同 token，不能证明是同一产品");
  }
  if (!containsModel(title, pageModel)) {
    return reject(`页面标题未包含目标型号 ${pageModel}，不能证明规格页归属`);
  }

  const seenFields = new Set<string>();
  const accepted: SpecPageObservationRequest[] = [];
  for (const observation of request.observations) {
    if (!observation || typeof observation.field !== "string" || observation.field.trim() === "") {
      return reject("每条 observation 必须包含 field/value/sourceQuote");
    }
    const field = observation.field.trim();
    if (seenFields.has(field)) {
      return reject(`字段 ${field} 在同一规格回执中重复`);
    }
    seenFields.add(field);

    const canonical = canonicalizeSpecValue(field, observation.value);
    if (!canonical.ok) {
      return reject(`${canonical.reason}${pageHint(request.text, field) ? `；页面候选：${pageHint(request.text, field)}` : ""}`);
    }
    const valueReason = validateSpecFieldValue(
      request.member.category,
      field,
      canonical.value,
    );
    if (valueReason !== null) return reject(valueReason);
    if (typeof observation.sourceQuote !== "string" || observation.sourceQuote.trim().length < 4) {
      return reject(`字段 ${field} 的 sourceQuote 不能为空`);
    }
    if (!pageContainsQuote(request.text, observation.sourceQuote)) {
      return reject(`字段 ${field} 的 sourceQuote 未出现在实际抓取正文中，可能是模型改写`);
    }
    if (!sourceQuoteContainsValue(field, canonical.value, observation.sourceQuote)) {
      const hint = pageHint(request.text, field);
      return reject(
        `字段 ${field} 的 sourceQuote 未包含目标值 ${JSON.stringify(canonical.value)}` +
          (hint === "" ? "" : `；页面候选：${hint}`),
      );
    }
    accepted.push({
      field,
      value: canonical.value,
      sourceQuote: observation.sourceQuote.trim(),
    });
  }

  return {
    ok: true,
    evidence: {
      sourceTitle: title,
      sourceId: url.hostname.toLowerCase(),
      authority: inferSpecAuthority(url),
      observations: accepted,
    },
  };
}
