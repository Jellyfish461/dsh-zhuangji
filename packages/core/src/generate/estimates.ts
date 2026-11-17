/**
 * F1 v1.10：行情估算草案与逐件确认。
 *
 * 日报/行情稿只产生 estimatedMin/MaxCents，绝不写入 BuildItem.priceCents。
 * 只有用户确认的电商商品页报价才进入正式价格。
 */

import type {
  AuditReport,
  Build,
  BuildItem,
  CoreCategory,
  CoverageGap,
  DeclaredSpecs,
  GenerationDraft,
  GenerationDraftRoute,
  PriceEstimate,
  Requirement,
} from "../model/index.ts";
import { NUMERIC_RANGES } from "../catalog/spec-observations.ts";
import { auditBuild } from "../report/audit.ts";
import { derivedRules } from "../rules/derived/index.ts";
import type { CandidateOfferSource } from "./anchors.ts";
import { allocateBudget, type BudgetAllocation } from "./budget.ts";
import { checkCoreCompatibility } from "./components.ts";
import {
  extractCnyCents,
  forbiddenPricePageReason,
  validateMarketOffer,
  validateUserConfirmedOffer,
} from "./market.ts";

const CORE_CATEGORIES: readonly CoreCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];
const COMPONENT_CATEGORIES = ["motherboard", "memory", "storage", "psu", "cooler", "case"] as const;
type ComponentCategory = (typeof COMPONENT_CATEGORIES)[number];
const ESTIMATE_MAX_AGE_DAYS = 7;
const ESTIMATE_BEAM_WIDTH = 200;

export interface MarketEstimateCandidateInput {
  category: CoreCategory;
  bundleId?: string | null;
  brand: string;
  model: string;
  rawText?: string;
  estimatedMinCents: number;
  estimatedMaxCents: number;
  declared?: Record<string, unknown>;
  sourceUrl: string;
  sourceTitle: string;
  sourceQuote: string;
  publishedAt: string;
  fetchedAt?: string;
}

export interface ConfirmedQuoteInput {
  category: CoreCategory;
  bundleId?: string | null;
  brand: string;
  model: string;
  priceCents: number;
  /**
   * 套装确认时可逐成员给出身份；不给时要求 quote.brand/model 同时覆盖全部成员
   * 的品牌与完整型号。
   */
  members?: Array<{ category: CoreCategory; brand: string; model: string }>;
  offer?: (CandidateOfferSource & { userConfirmed?: boolean }) | null;
}

export interface ValidatedEstimateCandidate {
  category: CoreCategory;
  bundleId: string | null;
  brand: string;
  model: string;
  rawText: string;
  estimatedMinCents: number;
  estimatedMaxCents: number;
  declared: Record<string, unknown>;
  sourceUrl: string;
  sourceTitle: string;
  sourceQuote: string;
  publishedAt: string;
  fetchedAt: string;
  input: MarketEstimateCandidateInput;
}

export interface RejectedEstimate {
  candidate: MarketEstimateCandidateInput;
  reason: string;
}

export interface RejectedQuote {
  quote: ConfirmedQuoteInput;
  reason: string;
}

export interface EstimateDraftAnalysis {
  draft: GenerationDraft | null;
  audit: AuditReport | null;
  allocation: BudgetAllocation;
  rejectedEstimates: RejectedEstimate[];
  rejectedQuotes: RejectedQuote[];
  confirmedQuotes: ValidatedQuote[];
  selectedEstimates: ValidatedEstimateCandidate[];
  gaps: CoverageGap[];
  estimatedTotalMinCents: number | null;
  estimatedTotalMaxCents: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCoreCategory(value: unknown): value is CoreCategory {
  return typeof value === "string" && CORE_CATEGORIES.includes(value as CoreCategory);
}

function validateDeclared(
  category: CoreCategory,
  declared: Record<string, unknown>,
): string | null {
  const number = (field: string): string | null => {
    const value = declared[field];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `declared.${field} 必须是数字`;
    }
    const range = NUMERIC_RANGES[field];
    if (range && (value < range[0] || value > range[1])) {
      return `declared.${field} 超出合理范围 ${range[0]}–${range[1]}`;
    }
    return null;
  };
  const text = (field: string): string | null =>
    typeof declared[field] === "string" && String(declared[field]).trim() !== ""
      ? null
      : `declared.${field} 必须是非空字符串`;
  const strings = (field: string): string | null =>
    Array.isArray(declared[field]) && declared[field].every((value) => typeof value === "string")
      ? null
      : `declared.${field} 必须是 string[]`;
  const numbers = (field: string): string | null =>
    Array.isArray(declared[field]) && declared[field].every((value) => typeof value === "number")
      ? null
      : `declared.${field} 必须是 number[]`;

  const checks: Array<() => string | null> = [];
  switch (category) {
    case "cpu":
      checks.push(
        () => text("socket"),
        () => number("cores"),
        () => number("threads"),
        () => number("tdpW"),
        () => strings("memoryTypes"),
        () => (typeof declared.hasIgpu === "boolean" ? null : "declared.hasIgpu 必须是布尔值"),
      );
      break;
    case "motherboard":
      checks.push(
        () => text("socket"),
        () => text("formFactor"),
        () => text("memoryType"),
        () => number("memorySlots"),
        () => number("m2Slots"),
      );
      break;
    case "gpu":
      checks.push(
        () => text("chipset"),
        () => number("vramGb"),
        () => number("lengthMm"),
        () => number("tdpW"),
        () => strings("powerConnectors"),
      );
      break;
    case "memory":
      checks.push(
        () => text("memoryType"),
        () => number("totalCapacityGb"),
        () => number("kitCount"),
        () => number("perStickGb"),
        () => number("speedMts"),
      );
      break;
    case "storage":
      checks.push(
        () => text("interface"),
        () => number("capacityGb"),
      );
      break;
    case "psu":
      checks.push(
        () => number("wattageW"),
        () => number("lengthMm"),
        () => strings("connectors"),
      );
      break;
    case "cooler": {
      const type = declared.type;
      checks.push(
        () => (type === "air" || type === "aio" ? null : "declared.type 必须是 air 或 aio"),
        () => number("tdpRatingW"),
        () => strings("supportedSockets"),
      );
      if (type === "air") checks.push(() => number("heightMm"));
      if (type === "aio") checks.push(() => number("radiatorSizeMm"));
      break;
    }
    case "case":
      checks.push(
        () => strings("supportedFormFactors"),
        () => number("maxGpuLengthMm"),
        () => number("maxCoolerHeightMm"),
        () => numbers("radiatorSupport"),
      );
      break;
  }
  for (const check of checks) {
    const reason = check();
    if (reason !== null) return reason;
  }
  return null;
}

function compactText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function quoteContainsFullModel(quote: string, model: string): boolean {
  const needle = compactText(model);
  return needle !== "" && compactText(quote).includes(needle);
}

function quoteContainsDate(quote: string, publishedAt: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(publishedAt);
  if (!match) return false;
  const [, year, month, day] = match;
  const patterns = [
    `${year}-${month}-${day}`,
    `${year}/${month}/${day}`,
    `${year}年${month}月${day}日`,
    `${Number(month)}月${Number(day)}日`,
  ];
  return patterns.some((pattern) => quote.includes(pattern));
}

function validateEstimate(
  candidate: MarketEstimateCandidateInput,
  now: string,
  rejected: RejectedEstimate[],
): ValidatedEstimateCandidate | null {
  const reject = (reason: string): null => {
    rejected.push({ candidate, reason });
    return null;
  };
  if (!isCoreCategory(candidate.category)) return reject("category 不是八大件品类");
  if (typeof candidate.brand !== "string" || candidate.brand.trim() === "") {
    return reject("brand 必须是非空品牌名");
  }
  if (typeof candidate.model !== "string" || candidate.model.trim() === "") {
    return reject("model 必须是非空完整型号");
  }
  if (
    !Number.isInteger(candidate.estimatedMinCents) ||
    !Number.isInteger(candidate.estimatedMaxCents) ||
    candidate.estimatedMinCents <= 0 ||
    candidate.estimatedMinCents > candidate.estimatedMaxCents
  ) {
    return reject("估算价必须是正整数分，且 min ≤ max");
  }
  if (typeof candidate.sourceUrl !== "string" || !/^https?:\/\//i.test(candidate.sourceUrl)) {
    return reject("sourceUrl 必须是 http(s) 行情/日报内容页");
  }
  const urlReason = forbiddenPricePageReason(candidate.sourceUrl);
  if (urlReason !== null) return reject(urlReason);
  if (typeof candidate.sourceTitle !== "string" || candidate.sourceTitle.trim() === "") {
    return reject("sourceTitle 必须说明行情来源");
  }
  const bundleId =
    typeof candidate.bundleId === "string" && candidate.bundleId.trim() !== ""
      ? candidate.bundleId.trim()
      : null;
  const forbiddenTitle =
    /(横评|对比|排行|排行榜|推荐|选购|装机|配置单|整机|套餐|套装|总价|合计|\d+\s*款|十大|怎么选)/;
  if (!bundleId && forbiddenTitle.test(candidate.sourceTitle)) {
    return reject("行情来源是整机/套装/多型号横评文章，不能从中反推单品价格");
  }
  if (
    typeof candidate.sourceQuote !== "string" ||
    candidate.sourceQuote.trim().length < 4 ||
    !/(?:[¥￥]\s*\d|\d+(?:\.\d+)?\s*(?:元|块))/.test(candidate.sourceQuote)
  ) {
    return reject("sourceQuote 必须逐字包含该配件的明确价格");
  }
  if (!bundleId && /(整机|套餐|套装|总价|合计|配置总价)/.test(candidate.sourceQuote)) {
    return reject("sourceQuote 是整机/套装总价，不能按比例拆成单品行情");
  }
  if (!quoteContainsFullModel(candidate.sourceQuote, candidate.model)) {
    return reject("sourceQuote 未同时包含该配件的完整型号");
  }
  if (
    typeof candidate.publishedAt !== "string" ||
    Number.isNaN(Date.parse(candidate.publishedAt))
  ) {
    return reject("publishedAt 必须是合法发布时间");
  }
  const nowMs = Date.parse(now);
  const ageDays = (nowMs - Date.parse(candidate.publishedAt)) / 86_400_000;
  if (ageDays < -0.1 || ageDays > ESTIMATE_MAX_AGE_DAYS) {
    return reject(`行情发布时间超过 ${ESTIMATE_MAX_AGE_DAYS} 天，不能用于估算`);
  }
  if (!quoteContainsDate(candidate.sourceQuote, candidate.publishedAt)) {
    return reject("sourceQuote 未在同一段原文中包含页面发布时间");
  }
  const quotedPrices = extractCnyCents(candidate.sourceQuote);
  if (
    !quotedPrices.includes(candidate.estimatedMinCents) ||
    !quotedPrices.includes(candidate.estimatedMaxCents)
  ) {
    return reject("sourceQuote 中的价格与估算区间不一致");
  }
  if (!isRecord(candidate.declared)) return reject("declared 必须包含关键规格");
  const declaredReason = validateDeclared(candidate.category, candidate.declared);
  if (declaredReason !== null) return reject(declaredReason);
  return {
    category: candidate.category,
    bundleId,
    brand: candidate.brand.trim(),
    model: candidate.model.trim(),
    rawText: candidate.rawText?.trim() || `${candidate.brand.trim()} ${candidate.model.trim()}`,
    estimatedMinCents: candidate.estimatedMinCents,
    estimatedMaxCents: candidate.estimatedMaxCents,
    declared: candidate.declared,
    sourceUrl: candidate.sourceUrl,
    sourceTitle: candidate.sourceTitle.trim(),
    sourceQuote: candidate.sourceQuote.trim(),
    publishedAt: candidate.publishedAt,
    fetchedAt:
      typeof candidate.fetchedAt === "string" && !Number.isNaN(Date.parse(candidate.fetchedAt))
        ? candidate.fetchedAt
        : now,
    input: candidate,
  };
}

function midpoint(candidate: ValidatedEstimateCandidate): number {
  return Math.round((candidate.estimatedMinCents + candidate.estimatedMaxCents) / 2);
}

interface EstimateUnit {
  id: string;
  members: ValidatedEstimateCandidate[];
  categories: CoreCategory[];
  minCents: number;
  maxCents: number;
  sourceUrl: string;
  sourceTitle: string;
  sourceQuote: string;
  publishedAt: string;
  fetchedAt: string;
}

function toUnits(
  candidates: readonly ValidatedEstimateCandidate[],
  rejected: RejectedEstimate[],
): EstimateUnit[] {
  const units: EstimateUnit[] = [];
  const grouped = new Map<string, ValidatedEstimateCandidate[]>();
  for (const candidate of candidates) {
    if (candidate.bundleId === null) {
      units.push({
        id: `single:${candidate.category}`,
        members: [candidate],
        categories: [candidate.category],
        minCents: candidate.estimatedMinCents,
        maxCents: candidate.estimatedMaxCents,
        sourceUrl: candidate.sourceUrl,
        sourceTitle: candidate.sourceTitle,
        sourceQuote: candidate.sourceQuote,
        publishedAt: candidate.publishedAt,
        fetchedAt: candidate.fetchedAt,
      });
      continue;
    }
    const group = grouped.get(candidate.bundleId) ?? [];
    group.push(candidate);
    grouped.set(candidate.bundleId, group);
  }
  for (const [bundleId, members] of grouped) {
    const categories = members.map((member) => member.category);
    const first = members[0];
    const invalid =
      members.length < 2
        ? "套装价格单元至少需要两个配件"
        : new Set(categories).size !== categories.length
          ? "套装价格单元包含重复品类"
          : members.some(
                (member) =>
                  member.estimatedMinCents !== first.estimatedMinCents ||
                  member.estimatedMaxCents !== first.estimatedMaxCents ||
                  member.sourceUrl !== first.sourceUrl ||
                  member.sourceQuote !== first.sourceQuote ||
                  member.sourceTitle !== first.sourceTitle ||
                  member.publishedAt !== first.publishedAt,
              )
            ? "套装成员必须共享同一总价区间和同一逐字报价"
            : null;
    if (invalid !== null) {
      for (const member of members) {
        rejected.push({ candidate: member.input, reason: invalid });
      }
      continue;
    }
    units.push({
      id: `bundle:${bundleId}`,
      members,
      categories,
      minCents: first.estimatedMinCents,
      maxCents: first.estimatedMaxCents,
      sourceUrl: first.sourceUrl,
      sourceTitle: first.sourceTitle,
      sourceQuote: first.sourceQuote,
      publishedAt: first.publishedAt,
      fetchedAt: first.fetchedAt,
    });
  }
  return units;
}

function selectedMap(
  units: readonly EstimateUnit[],
): Map<CoreCategory, ValidatedEstimateCandidate> {
  const map = new Map<CoreCategory, ValidatedEstimateCandidate>();
  for (const unit of units) {
    for (const member of unit.members) map.set(member.category, member);
  }
  return map;
}

function evaluateCompatibility(units: readonly EstimateUnit[]): boolean {
  const byCategory = selectedMap(units);
  const cpu = byCategory.get("cpu");
  const gpu = byCategory.get("gpu");
  if (!cpu || !gpu) return false;
  const parts = Object.fromEntries(
    COMPONENT_CATEGORIES.map((category) => [category, byCategory.get(category)]),
  ) as Record<ComponentCategory, ValidatedEstimateCandidate | undefined>;
  if (COMPONENT_CATEGORIES.some((category) => !parts[category])) return false;
  return (
    checkCoreCompatibility(cpu, gpu, {
      motherboard: parts.motherboard!,
      memory: parts.memory!,
      storage: parts.storage!,
      psu: parts.psu!,
      cooler: parts.cooler!,
      case: parts.case!,
    }).length === 0
  );
}

function validateQuote(
  quote: ConfirmedQuoteInput,
  unit: EstimateUnit,
  now: string,
  rejected: RejectedQuote[],
): ValidatedQuote | null {
  const reject = (reason: string): null => {
    rejected.push({ quote, reason });
    return null;
  };
  if (!unit.categories.includes(quote.category)) return reject("确认报价品类与草案不一致");
  if (unit.id.startsWith("bundle:")) {
    if (quote.bundleId !== unit.id.slice("bundle:".length)) {
      return reject("套装确认必须提供与草案一致的 bundleId");
    }
    if (quote.members && quote.members.length > 0) {
      const expected = new Map(unit.members.map((member) => [member.category, member]));
      if (
        quote.members.length !== unit.members.length ||
        quote.members.some((member) => {
          const selected = expected.get(member.category);
          return (
            !selected ||
            compactText(member.brand) !== compactText(selected.brand) ||
            compactText(member.model) !== compactText(selected.model)
          );
        })
      ) {
        return reject("套装确认的成员品牌型号与当前草案不一致");
      }
    } else {
      const combined = `${quote.brand} ${quote.model} ${quote.offer?.sourceQuote ?? ""}`;
      const compact = compactText(combined);
      if (
        unit.members.some(
          (member) =>
            !compact.includes(compactText(member.brand)) ||
            !compact.includes(compactText(member.model)),
        )
      ) {
        return reject("套装确认的品牌型号没有覆盖当前草案的全部成员");
      }
    }
  } else {
    const selected = unit.members[0];
    if (
      quote.brand.trim().toLowerCase() !== selected.brand.toLowerCase() ||
      quote.model.trim().toLowerCase() !== selected.model.toLowerCase()
    ) {
      return reject("确认报价的品牌型号与当前草案不一致；请重新选择候选");
    }
  }
  if (!Number.isInteger(quote.priceCents) || quote.priceCents <= 0) {
    return reject("确认价必须是正整数分");
  }
  const offer =
    quote.offer?.userConfirmed === true
      ? validateUserConfirmedOffer(quote.offer, now)
      : validateMarketOffer(quote.offer, now, quote.priceCents);
  if (offer.offer === null) return reject(offer.reason ?? "确认报价来源无效");
  return { ...quote, offer: offer.offer };
}

export interface ValidatedQuote extends ConfirmedQuoteInput {
  offer: CandidateOfferSource;
}

function buildEstimateItem(
  candidate: ValidatedEstimateCandidate,
  quote?: ValidatedQuote,
): BuildItem {
  return {
    category: candidate.category,
    quantity: 1,
    partId: null,
    rawText: candidate.rawText,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: quote?.priceCents ?? null,
    priceRefs: quote
      ? [
          {
            observationId: `${quote.offer.sourceId}:${quote.offer.observedAt}:${candidate.category}`,
            sourceId: quote.offer.platform,
            grade: quote.offer.priceGrade,
            observedAt: quote.offer.observedAt,
            sourceKind: quote.offer.sourceKind ?? "tool",
          },
        ]
      : [],
    ...(candidate.bundleId !== null ? { bundleId: candidate.bundleId } : {}),
    declared: candidate.declared as DeclaredSpecs,
  };
}

function emptyCatalog() {
  return {
    version: "estimated-draft",
    updatedAt: "",
    parts: [],
    byId: new Map(),
    byVariantKey: new Map(),
  };
}

function unitEstimate(unit: EstimateUnit): PriceEstimate {
  const brands = [...new Set(unit.members.map((member) => member.brand))];
  const models = unit.members.map((member) => member.model);
  return {
    category: unit.members[0].category,
    bundleId: unit.id.startsWith("bundle:") ? unit.id.slice("bundle:".length) : null,
    includedCategories: unit.categories,
    brand: brands.join(" + "),
    model: models.join(" + "),
    estimatedMinCents: unit.minCents,
    estimatedMaxCents: unit.maxCents,
    sourceUrl: unit.sourceUrl,
    sourceTitle: unit.sourceTitle,
    sourceQuote: unit.sourceQuote,
    publishedAt: unit.publishedAt,
    fetchedAt: unit.fetchedAt,
    basis: "marketEstimate",
  };
}

function labelForRoute(
  units: readonly EstimateUnit[],
  allocation: BudgetAllocation,
): GenerationDraftRoute["label"] {
  const gpuUnit = units.find((unit) => unit.categories.includes("gpu"));
  const cpuUnit = units.find((unit) => unit.categories.includes("cpu"));
  if (!gpuUnit || !cpuUnit) return "balanced";
  const gpuPlan =
    allocation.allocations.find((entry) => entry.category === "gpu")?.plannedCents ?? 0;
  const cpuPlan =
    allocation.allocations.find((entry) => entry.category === "cpu")?.plannedCents ?? 0;
  const gpuDelta = midpoint(gpuUnit.members[0]) - gpuPlan;
  const cpuDelta = midpoint(cpuUnit.members[0]) - cpuPlan;
  if (gpuDelta > 0 && gpuDelta >= cpuDelta) return "gpu";
  if (cpuDelta > 0 && cpuDelta > gpuDelta) return "cpu";
  return "balanced";
}

function routeFromUnits(
  requirement: Requirement,
  units: EstimateUnit[],
  allocation: BudgetAllocation,
  confirmedInputs: readonly ConfirmedQuoteInput[],
  now: string,
  index: number,
): {
  route: GenerationDraftRoute;
  audit: AuditReport;
  confirmedQuotes: ValidatedQuote[];
  rejectedQuotes: RejectedQuote[];
  pendingCategories: CoreCategory[];
  confirmedCategories: CoreCategory[];
} {
  const confirmedByUnit = new Map<string, ValidatedQuote>();
  const rejectedQuotes: RejectedQuote[] = [];
  for (const quote of confirmedInputs) {
    const unit = units.find((candidate) =>
      quote.bundleId
        ? candidate.id === `bundle:${quote.bundleId}`
        : candidate.id === `single:${quote.category}`,
    );
    if (!unit) continue;
    const accepted = validateQuote(quote, unit, now, rejectedQuotes);
    if (accepted) confirmedByUnit.set(unit.id, accepted);
  }
  const selected = selectedMap(units);
  const items = CORE_CATEGORIES.map((category) => {
    const member = selected.get(category)!;
    const unit = units.find((candidate) =>
      candidate.members.some((entry) => entry.category === category),
    )!;
    return buildEstimateItem(member, confirmedByUnit.get(unit.id));
  });
  const confirmedTotal = [...confirmedByUnit.values()].reduce(
    (sum, quote) => sum + quote.priceCents,
    0,
  );
  const confirmedCategories = CORE_CATEGORIES.filter((category) =>
    units.some((unit) => unit.categories.includes(category) && confirmedByUnit.has(unit.id)),
  );
  const confirmOrder = [...allocation.anchorOrder, ...COMPONENT_CATEGORIES];
  const pendingCategories = confirmOrder.filter(
    (category) => !confirmedCategories.includes(category),
  );
  const complete = pendingCategories.length === 0;
  const optionId = `estimate-option-${index + 1}`;
  const build: Build = {
    id: optionId,
    items,
    knownTotalCents: confirmedTotal,
    totalIsComplete: complete,
    budgetStatus:
      complete && confirmedTotal > allocation.planningBudgetCents
        ? "over"
        : complete
          ? "feasible"
          : "unknown",
    origin: {
      kind: "generated",
      rawText: `F1 行情估算路线 ${index + 1}`,
      label: "行情估算 + 用户逐件确认",
    },
    createdAt: now,
  };
  const ctx = {
    requirement,
    platformTable: { version: "none", platforms: {} },
    now,
    catalog: emptyCatalog(),
    rules: derivedRules,
    evidence: [],
    pricing: [],
  };
  const audit = auditBuild(build, ctx);
  const estimates = units.map(unitEstimate);
  const minCents = units.reduce((sum, unit) => sum + unit.minCents, 0);
  const maxCents = units.reduce((sum, unit) => sum + unit.maxCents, 0);
  const route: GenerationDraftRoute = {
    id: optionId,
    label: labelForRoute(units, allocation),
    build,
    estimates,
    estimatedMinCents: minCents,
    estimatedMaxCents: maxCents,
    budgetStatus:
      maxCents <= allocation.planningBudgetCents
        ? "within"
        : minCents <= allocation.planningBudgetCents
          ? "stretch"
          : "over",
  };
  return {
    route,
    audit,
    confirmedQuotes: [...confirmedByUnit.values()],
    rejectedQuotes,
    pendingCategories,
    confirmedCategories,
  };
}

export function createEstimateDraft(
  requirement: Requirement,
  estimateInputs: readonly MarketEstimateCandidateInput[],
  confirmedInputs: readonly ConfirmedQuoteInput[] = [],
  now = new Date().toISOString(),
  selectedOptionId?: string,
): EstimateDraftAnalysis {
  const allocation = allocateBudget(requirement);
  const rejectedEstimates: RejectedEstimate[] = [];
  const rejectedQuotes: RejectedQuote[] = [];
  if (allocation.status === "infeasible") {
    return {
      draft: null,
      audit: null,
      allocation,
      rejectedEstimates,
      rejectedQuotes,
      confirmedQuotes: [],
      selectedEstimates: [],
      gaps: [
        {
          kind: "insufficientEvidence",
          description: "预算低于最低规划预算，不能生成估算草案。",
          affectedItemIndexes: [],
          remediation: "提高预算或明确允许的预算弹性。",
        },
      ],
      estimatedTotalMinCents: null,
      estimatedTotalMaxCents: null,
    };
  }

  const validated = estimateInputs.flatMap((candidate) => {
    const accepted = validateEstimate(candidate, now, rejectedEstimates);
    return accepted === null ? [] : [accepted];
  });
  const units = toUnits(validated, rejectedEstimates);
  const coveredByUnits = new Set(units.flatMap((unit) => unit.categories));
  const missing = CORE_CATEGORIES.filter((category) => !coveredByUnits.has(category));
  if (missing.length > 0) {
    return {
      draft: null,
      audit: null,
      allocation,
      rejectedEstimates,
      rejectedQuotes,
      confirmedQuotes: [],
      selectedEstimates: [],
      gaps: [
        {
          kind: "insufficientEvidence",
          description: `估算草案缺少品类：${missing.join("、")}`,
          affectedItemIndexes: [],
          remediation: "继续搜索近期行情，补齐每个品类的品牌、型号、规格和估算区间。",
        },
      ],
      estimatedTotalMinCents: null,
      estimatedTotalMaxCents: null,
    };
  }

  type UnitState = { units: EstimateUnit[]; covered: Set<CoreCategory> };
  let beam: UnitState[] = [{ units: [], covered: new Set() }];
  while (beam.some((state) => state.covered.size < CORE_CATEGORIES.length)) {
    const expanded: UnitState[] = [];
    for (const state of beam) {
      if (state.covered.size === CORE_CATEGORIES.length) {
        expanded.push(state);
        continue;
      }
      const nextCategory = CORE_CATEGORIES.find((category) => !state.covered.has(category))!;
      const candidates = units.filter(
        (unit) =>
          unit.categories.includes(nextCategory) &&
          unit.categories.every((category) => !state.covered.has(category)),
      );
      for (const unit of candidates) {
        expanded.push({
          units: [...state.units, unit],
          covered: new Set([...state.covered, ...unit.categories]),
        });
      }
    }
    if (expanded.length === 0) break;
    beam = expanded
      .sort((left, right) => {
        const leftMid = left.units.reduce((sum, unit) => sum + midpoint(unit.members[0]), 0);
        const rightMid = right.units.reduce((sum, unit) => sum + midpoint(unit.members[0]), 0);
        return (
          Math.abs(leftMid - allocation.planningBudgetCents) -
            Math.abs(rightMid - allocation.planningBudgetCents) ||
          left.units
            .map((unit) => unit.id)
            .join("|")
            .localeCompare(right.units.map((unit) => unit.id).join("|"))
        );
      })
      .slice(0, ESTIMATE_BEAM_WIDTH);
  }
  const compatibleStates = beam.filter(
    (state) => state.covered.size === CORE_CATEGORIES.length && evaluateCompatibility(state.units),
  );
  if (compatibleStates.length === 0) {
    return {
      draft: null,
      audit: null,
      allocation,
      rejectedEstimates,
      rejectedQuotes,
      confirmedQuotes: [],
      selectedEstimates: [],
      gaps: [
        {
          kind: "insufficientEvidence",
          description: "近期行情候选中没有兼容的八大件估算组合。",
          affectedItemIndexes: [],
          remediation: "补充更多近期行情候选后重试。",
        },
      ],
      estimatedTotalMinCents: null,
      estimatedTotalMaxCents: null,
    };
  }

  const routeStates = compatibleStates.slice(0, 3);
  const previews = routeStates.map((state, index) =>
    routeFromUnits(requirement, state.units, allocation, [], now, index),
  );
  const selectedIndex = Math.max(
    0,
    previews.findIndex((entry) => entry.route.id === selectedOptionId),
  );
  const selectedState = routeStates[selectedIndex];
  const selected = routeFromUnits(
    requirement,
    selectedState.units,
    allocation,
    confirmedInputs,
    now,
    selectedIndex,
  );
  rejectedQuotes.push(...selected.rejectedQuotes);
  const options = previews.map((entry, index) =>
    index === selectedIndex ? selected.route : entry.route,
  );
  const build = selected.route.build;
  const estimates = selected.route.estimates;
  const complete = selected.pendingCategories.length === 0;
  const draft: GenerationDraft = {
    status: complete
      ? "ready"
      : selected.confirmedCategories.length > 0
        ? "collectingQuotes"
        : "estimated",
    build,
    estimates,
    pendingCategories: selected.pendingCategories,
    confirmedCategories: selected.confirmedCategories,
    nextConfirmCategory: selected.pendingCategories[0] ?? null,
    options,
    selectedOptionId: selected.route.id,
  };
  return {
    draft,
    audit: selected.audit,
    allocation,
    rejectedEstimates,
    rejectedQuotes,
    confirmedQuotes: selected.confirmedQuotes,
    selectedEstimates: selectedState.units.flatMap((unit) => unit.members),
    gaps: selected.audit.projection.evidence.gaps,
    estimatedTotalMinCents: selected.route.estimatedMinCents,
    estimatedTotalMaxCents: selected.route.estimatedMaxCents,
  };
}
