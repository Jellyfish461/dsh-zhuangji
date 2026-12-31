import {
  ALLOWED_FIELDS,
  canonicalizeSpecValue,
  observationUrlIssue,
  sourceQuoteContainsValue,
  validateSpecFieldValue,
} from "../catalog/spec-observations.ts";
import { modelsMatch } from "../catalog/text-match.ts";
import type {
  BudgetSummary,
  Build,
  BuildItem,
  Catalog,
  Category,
  CoreCategory,
  CoverageGap,
  DeclaredSpecs,
  InputIssue,
  ObservedOffer,
  OfferStock,
  PlatformTable,
  PriceSummary,
  ReportContext,
  Requirement,
  Rule,
  SpecObservationInput,
  StatelessBuild,
  StatelessBuildItem,
  StatelessGap,
  UnverifiedObservation,
} from "../model/index.ts";
import { normalizeRequirement } from "../generate/requirement.ts";
import { sumCents } from "../money.ts";
import { derivedRules } from "../rules/derived/index.ts";

export const CONTRACT_VERSION = "3.0.0" as const;

export const CORE_CATEGORIES: readonly CoreCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];

export const ALL_CATEGORIES: readonly Category[] = [
  ...CORE_CATEGORIES,
  "monitor",
  "keyboard_mouse",
  "fan",
  "os",
  "other",
];

export const EMPTY_CATALOG: Catalog = {
  version: "no-bundled-catalog",
  updatedAt: "",
  parts: [],
  byVariantKey: new Map(),
  byId: new Map(),
};

const STOCKS: readonly OfferStock[] = ["inStock", "outOfStock", "unknown"];
const BUILD_FIELDS = new Set(["id", "items"]);
const ITEM_FIELDS = new Set([
  "category",
  "quantity",
  "rawText",
  "brand",
  "model",
  "specs",
  "offers",
  "priceCents",
  "bundleId",
]);
const OFFER_FIELDS = new Set([
  "platform",
  "store",
  "url",
  "model",
  "sku",
  "priceCents",
  "stock",
  "specs",
  "sourceQuote",
  "observedAt",
]);

export interface PreparedItem {
  index: number;
  input: StatelessBuildItem;
  resolvedSpecs: DeclaredSpecs;
  effectivePriceCents: number | null;
  priceBasis: "explicit" | "singleOffer" | "lowestOffer" | null;
  selectedPriceOffer: ObservedOffer | null;
  observations: SpecObservationInput[];
  unverified: UnverifiedObservation[];
  gaps: StatelessGap[];
}

export interface PreparedBuild {
  input: StatelessBuild;
  items: PreparedItem[];
  price: PriceSummary;
  observations: SpecObservationInput[];
  unverified: UnverifiedObservation[];
  gaps: StatelessGap[];
  issues: InputIssue[];
}

export interface NormalizedRequirementForTool {
  requirement: Requirement | null;
  requirementIssues: string[];
  requirementAssumptions: string[];
  requirementQuestions: string[];
  budgetCents: number | null;
  budgetFlexibility: Requirement["budgetFlexibility"] | null;
}

export interface PrepareOptions {
  chooseLowestOffer?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCategory(value: unknown): value is Category {
  return typeof value === "string" && (ALL_CATEGORIES as readonly string[]).includes(value);
}

export function isCoreCategory(value: unknown): value is CoreCategory {
  return typeof value === "string" && (CORE_CATEGORIES as readonly string[]).includes(value);
}

function issue(
  issues: InputIssue[],
  path: string,
  code: InputIssue["code"],
  message: string,
  itemIndex?: number,
): void {
  issues.push({
    path,
    code,
    message,
    ...(itemIndex === undefined ? {} : { itemIndex }),
  });
}

function unknownFields(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  issues: InputIssue[],
  itemIndex?: number,
): void {
  for (const field of Object.keys(raw)) {
    if (allowed.has(field)) continue;
    issue(
      issues,
      `${path}.${field}`,
      "field",
      `未知字段 ${field}；允许字段：${[...allowed].join(", ")}`,
      itemIndex,
    );
  }
}

function nullableString(
  raw: unknown,
  path: string,
  issues: InputIssue[],
  options: { keepWhitespace?: boolean; itemIndex?: number } = {},
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    issue(issues, path, "type", "必须是字符串或 null", options.itemIndex);
    return null;
  }
  if (raw.trim() === "") {
    issue(issues, path, "field", "不能为空字符串；缺失请使用 null", options.itemIndex);
    return null;
  }
  return options.keepWhitespace ? raw : raw.trim();
}

function amount(
  raw: unknown,
  path: string,
  issues: InputIssue[],
  itemIndex?: number,
): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    issue(
      issues,
      path,
      "amount",
      `金额必须是正整数「分」或 null（实际：${JSON.stringify(raw)}）`,
      itemIndex,
    );
    return null;
  }
  return raw;
}

function canonicalSpecs(
  raw: unknown,
  category: Category,
  path: string,
  issues: InputIssue[],
  itemIndex: number,
): DeclaredSpecs {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) {
    issue(issues, path, "type", "specs 必须是对象", itemIndex);
    return {};
  }
  const out: DeclaredSpecs = {};
  for (const [field, rawValue] of Object.entries(raw)) {
    const fieldPath = `${path}.${field}`;
    const allowed = ALLOWED_FIELDS[category];
    if (allowed === undefined) {
      const primitive =
        typeof rawValue === "string" ||
        typeof rawValue === "number" ||
        typeof rawValue === "boolean";
      const stringArray =
        Array.isArray(rawValue) && rawValue.every((entry) => typeof entry === "string");
      const numberArray =
        Array.isArray(rawValue) && rawValue.every((entry) => typeof entry === "number");
      if (!primitive && !stringArray && !numberArray) {
        issue(
          issues,
          fieldPath,
          "type",
          "规格值必须是字符串、数字、布尔值或同类型数组",
          itemIndex,
        );
        continue;
      }
      out[field] = rawValue as DeclaredSpecs[string];
      continue;
    }
    if (!allowed.includes(field)) {
      issue(
        issues,
        fieldPath,
        "field",
        `字段 ${field} 不属于品类 ${category} 的可声明规格`,
        itemIndex,
      );
      continue;
    }
    const canonical = canonicalizeSpecValue(field, rawValue);
    if (!canonical.ok) {
      issue(issues, fieldPath, "field", canonical.reason, itemIndex);
      continue;
    }
    const invalid = validateSpecFieldValue(category, field, canonical.value);
    if (invalid !== null) {
      issue(
        issues,
        fieldPath,
        invalid.includes("超出合理范围") ? "range" : "field",
        invalid,
        itemIndex,
      );
      continue;
    }
    out[field] = canonical.value;
  }
  return out;
}

function parseOffer(
  raw: unknown,
  category: Category,
  itemIndex: number,
  offerIndex: number,
  issues: InputIssue[],
  itemPath: string,
): ObservedOffer {
  const path = `${itemPath}.offers[${offerIndex}]`;
  if (!isRecord(raw)) {
    issue(issues, path, "type", "报价观察必须是对象", itemIndex);
    return {
      platform: null,
      store: null,
      url: null,
      model: "",
      sku: null,
      priceCents: null,
      stock: null,
      specs: {},
      sourceQuote: null,
      observedAt: null,
    };
  }
  unknownFields(raw, OFFER_FIELDS, path, issues, itemIndex);

  let model = "";
  if (typeof raw.model !== "string" || raw.model.trim() === "") {
    issue(issues, `${path}.model`, "missing", "model 必须是非空字符串", itemIndex);
  } else {
    model = raw.model.trim();
  }

  const platform = nullableString(raw.platform, `${path}.platform`, issues, { itemIndex });
  const store = nullableString(raw.store, `${path}.store`, issues, { itemIndex });
  const sku = nullableString(raw.sku, `${path}.sku`, issues, { itemIndex });
  const sourceQuote = nullableString(raw.sourceQuote, `${path}.sourceQuote`, issues, {
    itemIndex,
    keepWhitespace: true,
  });

  const url = nullableString(raw.url, `${path}.url`, issues, { itemIndex });
  if (url !== null) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      issue(issues, `${path}.url`, "url", "url 必须是合法 URL", itemIndex);
      return emptyOffer(model);
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      issue(issues, `${path}.url`, "url", "url 只接受 http(s)", itemIndex);
    }
  }

  const observedAt = nullableString(raw.observedAt, `${path}.observedAt`, issues, {
    itemIndex,
  });
  if (observedAt !== null && Number.isNaN(Date.parse(observedAt))) {
    issue(issues, `${path}.observedAt`, "time", "observedAt 必须是合法 ISO 8601 时间", itemIndex);
  }

  let stock: OfferStock | null = null;
  if (raw.stock !== undefined && raw.stock !== null) {
    if (typeof raw.stock !== "string" || !STOCKS.includes(raw.stock as OfferStock)) {
      issue(
        issues,
        `${path}.stock`,
        "enum",
        'stock 只能是 "inStock" / "outOfStock" / "unknown" / null',
        itemIndex,
      );
    } else {
      stock = raw.stock as OfferStock;
    }
  }

  const priceCents = amount(raw.priceCents, `${path}.priceCents`, issues, itemIndex);
  const specs = canonicalSpecs(
    raw.specs,
    category,
    `${path}.specs`,
    issues,
    itemIndex,
  );

  return {
    platform,
    store,
    url,
    model,
    sku,
    priceCents,
    stock,
    specs,
    sourceQuote,
    observedAt,
  };
}

function emptyOffer(model = ""): ObservedOffer {
  return {
    platform: null,
    store: null,
    url: null,
    model,
    sku: null,
    priceCents: null,
    stock: null,
    specs: {},
    sourceQuote: null,
    observedAt: null,
  };
}

function parseItem(
  raw: unknown,
  index: number,
  issues: InputIssue[],
  itemPath: string,
): StatelessBuildItem {
  const path = itemPath;
  const fallback: StatelessBuildItem = {
    category: "other",
    quantity: 1,
    rawText: "",
    brand: null,
    model: null,
    specs: {},
    offers: [],
    priceCents: null,
    bundleId: null,
  };
  if (!isRecord(raw)) {
    issue(issues, path, "type", "配置项必须是对象", index);
    return fallback;
  }
  unknownFields(raw, ITEM_FIELDS, path, issues, index);

  let category: Category = "other";
  if (!isCategory(raw.category)) {
    issue(
      issues,
      `${path}.category`,
      "enum",
      `category 必须是 ${ALL_CATEGORIES.join(" / ")} 之一`,
      index,
    );
  } else {
    category = raw.category;
  }

  let quantity = 1;
  if (raw.quantity !== undefined && raw.quantity !== null) {
    if (
      typeof raw.quantity !== "number" ||
      !Number.isInteger(raw.quantity) ||
      raw.quantity <= 0
    ) {
      issue(issues, `${path}.quantity`, "field", "quantity 必须是正整数", index);
    } else {
      quantity = raw.quantity;
    }
  }

  let rawText = "";
  if (typeof raw.rawText !== "string" || raw.rawText.trim() === "") {
    issue(issues, `${path}.rawText`, "missing", "rawText 必须是非空字符串", index);
  } else {
    rawText = raw.rawText;
  }

  const brand = nullableString(raw.brand, `${path}.brand`, issues, { itemIndex: index });
  const model = nullableString(raw.model, `${path}.model`, issues, { itemIndex: index });
  const specs = canonicalSpecs(raw.specs, category, `${path}.specs`, issues, index);
  const priceCents = amount(raw.priceCents, `${path}.priceCents`, issues, index);
  const bundleId = nullableString(raw.bundleId, `${path}.bundleId`, issues, {
    itemIndex: index,
  });

  const offers: ObservedOffer[] = [];
  if (raw.offers !== undefined && raw.offers !== null) {
    if (!Array.isArray(raw.offers)) {
      issue(issues, `${path}.offers`, "type", "offers 必须是数组或 null", index);
    } else {
      raw.offers.forEach((offer, offerIndex) => {
        offers.push(
          parseOffer(offer, category, index, offerIndex, issues, path),
        );
      });
    }
  }

  return {
    category,
    quantity,
    rawText,
    brand,
    model,
    specs,
    offers,
    priceCents,
    bundleId,
  };
}

function offerSortKey(offer: ObservedOffer, index: number): string {
  const stockRank = offer.stock === "inStock" ? "0" : offer.stock === "outOfStock" ? "2" : "1";
  return [
    String(offer.priceCents ?? Number.MAX_SAFE_INTEGER).padStart(12, "0"),
    stockRank,
    offer.url ?? "",
    offer.platform ?? "",
    offer.store ?? "",
    offer.sku ?? "",
    offer.model,
    String(index).padStart(5, "0"),
  ].join("\u0000");
}

function sortedOfferIndexes(offers: readonly ObservedOffer[]): number[] {
  return offers
    .map((offer, index) => ({ offer, index }))
    .sort((left, right) =>
      offerSortKey(left.offer, left.index).localeCompare(
        offerSortKey(right.offer, right.index),
      ),
    )
    .map((entry) => entry.index);
}

function yuanTokenToCents(token: string): number | null {
  const [whole, fraction = ""] = token.split(".");
  if (fraction.length > 2) return null;
  const wholeNumber = Number(whole);
  if (!Number.isSafeInteger(wholeNumber)) return null;
  const cents =
    wholeNumber * 100 +
    (fraction === "" ? 0 : Number(fraction.padEnd(2, "0")));
  return Number.isSafeInteger(cents) ? cents : null;
}

function quoteContainsPrice(quote: string, priceCents: number): boolean {
  const normalized = quote.normalize("NFKC").replace(/,/g, "");
  const tokens =
    normalized.match(/(?<![\d.])\d+(?:\.\d+)?(?![\d.])/g) ?? [];
  return tokens.some((token) => yuanTokenToCents(token) === priceCents);
}

function offerModelMismatchReason(
  itemModel: string | null,
  offerModel: string,
): string | null {
  if (itemModel === null) return null;
  if (offerModel.trim() === "") {
    return `报价观察缺少可核对型号（配置项型号「${itemModel}」）`;
  }
  if (modelsMatch(itemModel, offerModel)) return null;
  return `报价观察型号「${offerModel}」与配置项型号「${itemModel}」不一致`;
}

function offerMatchesItemModel(
  itemModel: string | null,
  offerModel: string,
): boolean {
  return offerModelMismatchReason(itemModel, offerModel) === null;
}

export function offerPriceProvenance(
  offer: ObservedOffer | null,
  itemPriceCents: number | null,
  itemModel: string | null,
): { status: "complete" | "incomplete" | "callerOnly"; reasons: string[] } {
  if (offer === null) {
    return {
      status: itemPriceCents === null ? "incomplete" : "callerOnly",
      reasons:
        itemPriceCents === null
          ? ["未提供价格"]
          : ["价格来自调用方显式字段，没有绑定具体报价观察"],
    };
  }
  const reasons: string[] = [];
  if (offer.url === null) {
    reasons.push("缺少 URL");
  } else {
    const urlIssue = observationUrlIssue(offer.url);
    if (urlIssue !== null) reasons.push(`来源 URL 不可复核（${urlIssue}）`);
  }
  const modelMismatch = offerModelMismatchReason(itemModel, offer.model);
  if (modelMismatch !== null) reasons.push(modelMismatch);
  if (offer.observedAt === null || Number.isNaN(Date.parse(offer.observedAt))) {
    reasons.push("缺少观察时间");
  }
  if (offer.sourceQuote === null || offer.sourceQuote.trim().length < 4) {
    reasons.push("缺少来源逐字引用");
  } else if (
    offer.priceCents !== null &&
    !quoteContainsPrice(offer.sourceQuote, offer.priceCents)
  ) {
    reasons.push("sourceQuote 未包含被引用的金额");
  }
  return {
    status: reasons.length === 0 ? "complete" : "incomplete",
    reasons,
  };
}

function resolvePrice(
  item: StatelessBuildItem,
  index: number,
  gaps: StatelessGap[],
  unverified: UnverifiedObservation[],
  chooseLowestOffer: boolean,
): {
  priceCents: number | null;
  basis: "explicit" | "singleOffer" | "lowestOffer" | null;
  offer: ObservedOffer | null;
} {
  for (const [offerIndex, offer] of item.offers.entries()) {
    const mismatch = offerModelMismatchReason(item.model, offer.model);
    if (mismatch === null) continue;
    unverified.push({
      itemIndex: index,
      category: item.category,
      field: "model",
      value: offer.model,
      reason: `${mismatch}，未采用该报价及其规格`,
      offerIndex,
      url: offer.url,
      observedAt: offer.observedAt,
    });
  }

  if (item.priceCents !== null) {
    const matching = sortedOfferIndexes(item.offers)
      .map((offerIndex) => ({
        offerIndex,
        offer: item.offers[offerIndex]!,
      }))
      .filter(
        ({ offer }) =>
          offerMatchesItemModel(item.model, offer.model) &&
          offer.priceCents === item.priceCents,
      );
    const chosen = matching[0] ?? null;
    const selected = chosen?.offer ?? null;
    if (selected === null) {
      unverified.push({
        itemIndex: index,
        category: item.category,
        field: "priceCents",
        value: item.priceCents,
        reason: "显式价格没有绑定同金额且型号一致的 ObservedOffer，来源未完整核实",
        offerIndex: null,
        url: null,
        observedAt: null,
      });
    } else {
      const provenance = offerPriceProvenance(
        selected,
        item.priceCents,
        item.model,
      );
      if (provenance.status === "incomplete") {
        unverified.push({
          itemIndex: index,
          category: item.category,
          field: "priceCents",
          value: item.priceCents,
          reason: provenance.reasons.join("；"),
          offerIndex: chosen!.offerIndex,
          url: selected.url,
          observedAt: selected.observedAt,
        });
      }
    }
    return { priceCents: item.priceCents, basis: "explicit", offer: selected };
  }

  const eligible = sortedOfferIndexes(item.offers)
    .map((offerIndex) => ({ offerIndex, offer: item.offers[offerIndex]! }))
    .filter(
      ({ offer }) =>
        offerMatchesItemModel(item.model, offer.model) &&
        offer.priceCents !== null &&
        offer.stock !== "outOfStock",
    );
  const distinct = [...new Set(eligible.map(({ offer }) => offer.priceCents as number))];
  if (distinct.length === 0) {
    return { priceCents: null, basis: null, offer: null };
  }
  if (chooseLowestOffer && distinct.length > 1) {
    const chosen = eligible[0]!;
    const priceCents = chosen.offer.priceCents as number;
    const provenance = offerPriceProvenance(
      chosen.offer,
      priceCents,
      item.model,
    );
    if (provenance.status === "incomplete") {
      unverified.push({
        itemIndex: index,
        category: item.category,
        field: "priceCents",
        value: priceCents,
        reason: provenance.reasons.join("；"),
        offerIndex: chosen.offerIndex,
        url: chosen.offer.url,
        observedAt: chosen.offer.observedAt,
      });
    }
    return { priceCents, basis: "lowestOffer", offer: chosen.offer };
  }
  if (distinct.length > 1) {
    gaps.push({
      kind: "ambiguousPrice",
      description:
        `第 ${index + 1} 项存在多个不同报价（${distinct.join(" / ")} 分），` +
        "未指定采用哪一项；工具不会自行挑选金额。",
      affectedItemIndexes: [index],
      remediation: "请用 priceCents 明确采用的价格，或删除不采用的报价后重试。",
    });
    return { priceCents: null, basis: null, offer: null };
  }
  const chosen = eligible.find(({ offer }) => offer.priceCents === distinct[0])!;
  const provenance = offerPriceProvenance(
    chosen.offer,
    distinct[0]!,
    item.model,
  );
  if (provenance.status === "incomplete") {
    unverified.push({
      itemIndex: index,
      category: item.category,
      field: "priceCents",
      value: distinct[0]!,
      reason: provenance.reasons.join("；"),
      offerIndex: chosen.offerIndex,
      url: chosen.offer.url,
      observedAt: chosen.offer.observedAt,
    });
  }
  return {
    priceCents: distinct[0]!,
    basis: "singleOffer",
    offer: chosen.offer,
  };
}

function sourceOfOfferSpec(
  offer: ObservedOffer,
  field: string,
  value: string | number | boolean | string[] | number[],
  itemModel: string | null,
): { complete: boolean; reason: string | null } {
  const modelMismatch = offerModelMismatchReason(itemModel, offer.model);
  if (modelMismatch !== null) {
    return { complete: false, reason: modelMismatch };
  }
  if (
    offer.url === null ||
    offer.observedAt === null ||
    Number.isNaN(Date.parse(offer.observedAt))
  ) {
    return { complete: false, reason: "报价观察缺少 URL 或观察时间" };
  }
  const urlIssue = observationUrlIssue(offer.url);
  if (urlIssue !== null) {
    return {
      complete: false,
      reason: `报价观察来源 URL 不可复核（${urlIssue}）`,
    };
  }
  if (offer.sourceQuote === null || offer.sourceQuote.trim().length < 4) {
    return { complete: false, reason: "报价观察缺少页面逐字引用" };
  }
  if (!sourceQuoteContainsValue(field, value, offer.sourceQuote)) {
    return {
      complete: false,
      reason: `sourceQuote 未包含字段 ${field} 的取值 ${JSON.stringify(value)}`,
    };
  }
  return { complete: true, reason: null };
}

function prepareSpecs(
  item: StatelessBuildItem,
  index: number,
  observations: SpecObservationInput[],
  unverified: UnverifiedObservation[],
  gaps: StatelessGap[],
): DeclaredSpecs {
  type CandidateValue = {
    value: string | number | boolean | string[] | number[];
    source: "item" | "offer";
    offerIndex: number | null;
    offer: ObservedOffer | null;
    complete: boolean;
    reason: string | null;
  };
  const byField = new Map<string, CandidateValue[]>();
  const add = (field: string, entry: CandidateValue): void => {
    const list = byField.get(field) ?? [];
    list.push(entry);
    byField.set(field, list);
  };
  for (const [field, value] of Object.entries(item.specs)) {
    add(field, {
      value,
      source: "item",
      offerIndex: null,
      offer: null,
      complete: false,
      reason: null,
    });
  }
  item.offers.forEach((offer, offerIndex) => {
    if (!offerMatchesItemModel(item.model, offer.model)) return;
    for (const [field, value] of Object.entries(offer.specs)) {
      const provenance = sourceOfOfferSpec(offer, field, value, item.model);
      add(field, {
        value,
        source: "offer",
        offerIndex,
        offer,
        complete: provenance.complete,
        reason: provenance.reason,
      });
    }
  });

  const resolved: DeclaredSpecs = {};
  for (const [field, values] of [...byField.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const distinct = [
      ...new Set(values.map((entry) => JSON.stringify(entry.value))),
    ];
    if (distinct.length > 1) {
      gaps.push({
        kind: "specConflict",
        description:
          `第 ${index + 1} 项字段 ${field} 在配置声明与观察中存在不同取值：` +
          `${distinct.join(" / ")}；规则已跳过该字段，不按冲突值作硬结论。`,
        affectedItemIndexes: [index],
        remediation: "请核对官网或卖家信息，统一该字段后重新调用工具。",
      });
      continue;
    }

    const value = values[0]!.value;
    resolved[field] = value;
    const complete = values.find((entry) => entry.complete) ?? null;
    if (complete !== null && complete.offer !== null) {
      observations.push({
        itemIndex: index,
        field,
        value,
        authority: "S2-curated",
        sourceId:
          complete.offer.platform ??
          complete.offer.store ??
          complete.offer.model ??
          "observed-offer",
        sourceUrl: complete.offer.url as string,
        sourceQuote: complete.offer.sourceQuote as string,
        fetchedAt: complete.offer.observedAt as string,
      });
    } else {
      const declared = values.find((entry) => entry.source === "item");
      if (declared !== undefined) {
        unverified.push({
          itemIndex: index,
          category: item.category,
          field,
          value,
          reason: "规格来自调用方声明，未绑定 URL、观察时间和逐字引用的完整来源",
          offerIndex: null,
          url: null,
          observedAt: null,
        });
      }
    }

    for (const entry of values) {
      if (entry.source !== "offer" || entry.complete || entry.offer === null) continue;
      unverified.push({
        itemIndex: index,
        category: item.category,
        field,
        value,
        reason: entry.reason ?? "报价观察的来源信息不完整",
        offerIndex: entry.offerIndex,
        url: entry.offer.url,
        observedAt: entry.offer.observedAt,
      });
    }
  }
  return resolved;
}

function offerSourceId(offer: ObservedOffer): string {
  if (offer.platform !== null) return offer.platform;
  if (offer.store !== null) return offer.store;
  if (offer.url !== null) {
    try {
      return new URL(offer.url).hostname;
    } catch {
      // parseOffer 已拒绝非法 URL；此处只做防御性回退。
    }
  }
  return offer.model || "unknown-offer";
}

function buildLegacyItems(items: readonly PreparedItem[]): BuildItem[] {
  return items.map((entry) => {
    const offer = entry.selectedPriceOffer;
    const provenance = offerPriceProvenance(
      offer,
      entry.effectivePriceCents,
      entry.input.model,
    );
    return {
      category: entry.input.category,
      quantity: entry.input.quantity,
      partId: null,
      rawText: entry.input.rawText,
      matchConfidence: "none",
      matchCandidates: [],
      priceCents: entry.effectivePriceCents,
      priceRefs:
        entry.effectivePriceCents !== null && offer !== null
          ? [
              {
                observationId: `obs:${entry.index}`,
                sourceId: offerSourceId(offer),
                grade: provenance.status === "complete" ? "E1" : "E3",
                observedAt: offer.observedAt ?? "",
                sourceKind: "user",
              },
            ]
          : [],
      ...(entry.input.bundleId !== null ? { bundleId: entry.input.bundleId } : {}),
      ...(Object.keys(entry.resolvedSpecs).length > 0
        ? { declared: entry.resolvedSpecs }
        : {}),
    };
  });
}

function assemblePreparedItems(
  parsedItems: StatelessBuildItem[],
  issues: InputIssue[],
  options: PrepareOptions,
  id: string | null,
  itemPath: (index: number) => string,
): PreparedBuild {
  const gaps: StatelessGap[] = [];
  const unverified: UnverifiedObservation[] = [];
  const observations: SpecObservationInput[] = [];

  const prices = parsedItems.map((item, index) =>
    resolvePrice(item, index, gaps, unverified, options.chooseLowestOffer === true),
  );

  const bundleGroups = new Map<string, number[]>();
  parsedItems.forEach((item, index) => {
    if (item.bundleId !== null) {
      const list = bundleGroups.get(item.bundleId) ?? [];
      list.push(index);
      bundleGroups.set(item.bundleId, list);
    }
  });
  for (const [bundleId, indexes] of bundleGroups) {
    if (indexes.length < 2) {
      issue(
        issues,
        `${itemPath(indexes[0]!)}.bundleId`,
        "bundle",
        `bundleId「${bundleId}」至少需要两个配置项共同组成套装`,
        indexes[0],
      );
      continue;
    }
    const values = indexes.map((index) => prices[index]!.priceCents);
    if (values.every((value) => value === null)) {
      continue;
    }
    if (values.some((value) => value === null)) {
      issue(
        issues,
        `${itemPath(indexes[0]!)}.bundleId`,
        "bundle",
        `套装「${bundleId}」的成员价格必须全部提供且相同，或全部为 null`,
        indexes[0],
      );
      continue;
    }
    if (new Set(values).size > 1) {
      issue(
        issues,
        `${itemPath(indexes[0]!)}.bundleId`,
        "bundle",
        `套装「${bundleId}」的成员价格不一致：${values.join(" / ")} 分`,
        indexes[0],
      );
    }
  }

  const preparedItems: PreparedItem[] = parsedItems.map((item, index) => {
    const resolvedSpecs = prepareSpecs(
      item,
      index,
      observations,
      unverified,
      gaps,
    );
    const price = prices[index]!;
    return {
      index,
      input: item,
      resolvedSpecs,
      effectivePriceCents: price.priceCents,
      priceBasis: price.basis,
      selectedPriceOffer: price.offer,
      observations: observations.filter((entry) => entry.itemIndex === index),
      unverified: unverified.filter((entry) => entry.itemIndex === index),
      gaps: gaps.filter((entry) =>
        entry.affectedItemIndexes.includes(index),
      ),
    };
  });

  const itemPrices = new Map<number, number>();
  const bundlePrices = new Map<string, number>();
  for (const entry of preparedItems) {
    if (entry.effectivePriceCents === null) continue;
    if (entry.input.bundleId !== null) {
      bundlePrices.set(entry.input.bundleId, entry.effectivePriceCents);
    } else {
      itemPrices.set(entry.index, entry.effectivePriceCents * entry.input.quantity);
    }
  }
  const knownTotalCents = sumCents([
    ...itemPrices.values(),
    ...bundlePrices.values(),
  ]);
  const missingPriceItemIndexes = preparedItems
    .filter((entry) => entry.effectivePriceCents === null)
    .map((entry) => entry.index);
  const price: PriceSummary = {
    knownTotalCents,
    totalIsComplete:
      preparedItems.length > 0 && missingPriceItemIndexes.length === 0,
    missingPriceItemIndexes,
    bundleIds: [...bundleGroups.keys()].sort(),
  };

  const input: StatelessBuild = { id, items: parsedItems };

  return {
    input,
    items: preparedItems,
    price,
    observations,
    unverified,
    gaps,
    issues,
  };
}

export function prepareStatelessBuild(
  raw: unknown,
  pathPrefix = "build",
  options: PrepareOptions = {},
): PreparedBuild {
  const issues: InputIssue[] = [];
  const source = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) {
    issue(issues, pathPrefix, "type", "build 必须是对象");
  }
  if (isRecord(raw)) {
    unknownFields(raw, BUILD_FIELDS, pathPrefix, issues);
  }

  let id: string | null = null;
  if (source.id !== undefined && source.id !== null) {
    if (typeof source.id !== "string") {
      issue(issues, `${pathPrefix}.id`, "type", "id 必须是字符串或 null");
    } else if (source.id.trim() === "") {
      issue(issues, `${pathPrefix}.id`, "field", "id 不能为空字符串；缺失请使用 null");
    } else {
      id = source.id.trim();
    }
  }

  let rawItems: unknown[] = [];
  if (!Array.isArray(source.items)) {
    issue(
      issues,
      `${pathPrefix}.items`,
      source.items === undefined ? "missing" : "type",
      "items 必须是配置项数组",
    );
  } else {
    rawItems = source.items;
    if (rawItems.length === 0) {
      issue(issues, `${pathPrefix}.items`, "missing", "items 至少需要一个配置项");
    }
  }

  const parsedItems = rawItems.map((item, index) =>
    parseItem(item, index, issues, `${pathPrefix}.items[${index}]`),
  );
  return assemblePreparedItems(
    parsedItems,
    issues,
    options,
    id,
    (index) => `${pathPrefix}.items[${index}]`,
  );
}

export function prepareStatelessCandidates(
  raw: unknown,
  pathPrefix = "candidates",
  options: PrepareOptions = {},
): PreparedBuild {
  const issues: InputIssue[] = [];
  let rawItems: unknown[] = [];
  if (!Array.isArray(raw)) {
    issue(
      issues,
      pathPrefix,
      raw === undefined ? "missing" : "type",
      "candidates 必须是配置项数组",
    );
  } else {
    rawItems = raw;
    if (rawItems.length === 0) {
      issue(issues, pathPrefix, "missing", "candidates 至少需要一个配置项");
    }
  }
  const parsedItems = rawItems.map((item, index) =>
    parseItem(item, index, issues, `${pathPrefix}[${index}]`),
  );
  return assemblePreparedItems(
    parsedItems,
    issues,
    options,
    null,
    (index) => `${pathPrefix}[${index}]`,
  );
}

export function preparedToLegacyBuild(
  prepared: PreparedBuild,
  now: string,
  requirement: Requirement | null = null,
  fallbackId = "stateless-build",
): Build {
  const items = buildLegacyItems(prepared.items);
  const budget = computeBudget(prepared.price, requirement, null);
  return {
    id: prepared.input.id ?? fallbackId,
    items,
    knownTotalCents: prepared.price.knownTotalCents,
    totalIsComplete: prepared.price.totalIsComplete,
    budgetStatus: budget.budgetStatus,
    origin: {
      kind: "userManual",
      rawText: null,
      label: "v3 caller input",
    },
    createdAt: now,
  };
}

export function normalizeRequirementForTool(
  raw: unknown,
): NormalizedRequirementForTool {
  if (raw === undefined || raw === null) {
    return {
      requirement: null,
      requirementIssues: [],
      requirementAssumptions: [],
      requirementQuestions: [],
      budgetCents: null,
      budgetFlexibility: null,
    };
  }
  const normalized = normalizeRequirement(raw);
  let budgetCents = normalized.requirement?.budgetCents ?? null;
  let budgetFlexibility = normalized.requirement?.budgetFlexibility ?? null;
  if (
    budgetCents === null &&
    isRecord(raw) &&
    typeof raw.budgetCents === "number" &&
    Number.isInteger(raw.budgetCents) &&
    raw.budgetCents > 0
  ) {
    budgetCents = raw.budgetCents;
  }
  if (
    budgetFlexibility === null &&
    isRecord(raw) &&
    typeof raw.budgetFlexibility === "string" &&
    ["hard", "flexible10", "flexible20", "unlimited"].includes(raw.budgetFlexibility)
  ) {
    budgetFlexibility = raw.budgetFlexibility as Requirement["budgetFlexibility"];
  }
  if (budgetCents !== null && budgetFlexibility === null) {
    budgetFlexibility = "hard";
  }
  return {
    requirement: normalized.requirement,
    requirementIssues: normalized.issues,
    requirementAssumptions: normalized.assumptions,
    requirementQuestions: normalized.questions,
    budgetCents,
    budgetFlexibility,
  };
}

export function computeBudget(
  price: PriceSummary,
  requirement: Requirement | null,
  rawRequirement: unknown,
): BudgetSummary {
  const normalized = normalizeRequirementForTool(rawRequirement);
  const budgetCents = requirement?.budgetCents ?? normalized.budgetCents;
  const budgetFlexibility =
    requirement?.budgetFlexibility ?? normalized.budgetFlexibility;
  let budgetStatus: BudgetSummary["budgetStatus"] = "unknown";
  if (price.totalIsComplete && budgetCents !== null && budgetFlexibility !== null) {
    if (budgetFlexibility === "unlimited") {
      budgetStatus = "feasible";
    } else if (price.knownTotalCents <= budgetCents) {
      budgetStatus = "feasible";
    } else {
      const multiplier =
        budgetFlexibility === "flexible10"
          ? 1.1
          : budgetFlexibility === "flexible20"
            ? 1.2
            : 1;
      budgetStatus =
        price.knownTotalCents <= Math.floor(budgetCents * multiplier)
          ? "tight"
          : "over";
    }
  }
  return {
    ...price,
    budgetCents,
    budgetFlexibility,
    budgetStatus,
    budgetDeltaCents:
      price.totalIsComplete && budgetCents !== null
        ? budgetCents - price.knownTotalCents
        : null,
  };
}

export function makeGap(
  kind: StatelessGap["kind"],
  description: string,
  remediation: string | null,
  affectedItemIndexes: number[] = [],
): StatelessGap {
  return {
    kind,
    description,
    affectedItemIndexes,
    remediation,
  };
}

export function dedupeGaps(gaps: readonly StatelessGap[]): StatelessGap[] {
  const seen = new Set<string>();
  const out: StatelessGap[] = [];
  for (const gap of gaps) {
    const key = `${gap.kind}|${gap.description}|${gap.affectedItemIndexes.join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(gap);
  }
  return out;
}

export const DEFAULT_ASSUMPTIONS = [
  "输入由调用方提供；插件只检查结构并执行确定性规则，不宣称已独立验证来源。",
  "金额统一使用整数分；缺失保持 null，不猜测金额或规格。",
];

export const DEFAULT_BASIS = [
  "规则、兼容性、预算合计与排序全部由确定性代码计算。",
  "同一输入在相同规则版本下得到稳定结果；工具不保存会话状态。",
];

export interface StatelessContextOptions {
  now: string;
  rules?: Rule[];
  platformTable?: PlatformTable;
}

export function makeReportContext(
  requirement: Requirement | null,
  observations: SpecObservationInput[],
  options: StatelessContextOptions,
): ReportContext {
  return {
    requirement,
    platformTable: options.platformTable ?? { version: "none", platforms: {} },
    now: options.now,
    catalog: EMPTY_CATALOG,
    rules: options.rules ?? derivedRules,
    evidence: [],
    pricing: [],
    specObservations: observations,
  };
}

export function missingPriceGaps(prepared: PreparedBuild): StatelessGap[] {
  const ambiguous = new Set(
    prepared.gaps
      .filter((gap) => gap.kind === "ambiguousPrice")
      .flatMap((gap) => gap.affectedItemIndexes),
  );
  return prepared.items.flatMap((entry) => {
    if (entry.effectivePriceCents !== null || ambiguous.has(entry.index)) return [];
    return [
      makeGap(
        "missingPrice",
        `第 ${entry.index + 1} 项「${entry.input.rawText}」未提供可采用的整数分价格。`,
        "通过宿主工具或用户补充价格，并在输入中明确 priceCents 后重试。",
        [entry.index],
      ),
    ];
  });
}

export function incompleteObservationGaps(
  unverified: readonly UnverifiedObservation[],
): StatelessGap[] {
  const grouped = new Map<string, { itemIndex: number; fields: string[] }>();
  for (const entry of unverified) {
    const key = `${entry.side ?? ""}:${entry.itemIndex}`;
    const group = grouped.get(key) ?? { itemIndex: entry.itemIndex, fields: [] };
    if (!group.fields.includes(entry.field)) group.fields.push(entry.field);
    grouped.set(key, group);
  }
  return [...grouped.values()].map((group) =>
    makeGap(
      "incompleteObservation",
      `第 ${group.itemIndex + 1} 项的 ${group.fields.join("、")} 来源不完整或仅调用方声明，未完整核实。`,
      "补充 URL、观察时间、逐字 sourceQuote，并确保引用包含对应值。",
      [group.itemIndex],
    ),
  );
}

export function auditCoverageGaps(
  gaps: readonly CoverageGap[],
): StatelessGap[] {
  return gaps
    .filter((gap) => gap.kind !== "unmatchedPart")
    .map((gap) => ({
      kind: gap.kind,
      description: gap.description,
      affectedItemIndexes: [...gap.affectedItemIndexes],
      remediation: gap.remediation,
    }));
}

