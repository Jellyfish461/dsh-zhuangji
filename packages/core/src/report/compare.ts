/**
 * F2 配置比较（T-5.1 / F2-01）。
 *
 * 本阶段只实现「输入归一化与可比性判断」：先判断两份配置是否在同一个
 * 包含范围内，再分别说明价格口径与需求口径。逐件 Diff、条件推荐和升级路径
 * 由后续任务填充，不能在这里用猜测值占位。
 *
 * `normalization.comparable` 的语义：
 *  - 表示**规格与兼容性**能否直接逐项比较；
 *  - 价格不完整/渠道不同只影响价格结论，写入 `adjustments`，不把整份配置判为不可比；
 *  - 一份含显示器/键鼠/OS/风扇而另一份不含时，包含范围不同，判为不可比。
 */

import type {
  AuditReport,
  Build,
  BuildItem,
  Category,
  ComparisonReport,
  ConditionalRecommendation,
  CoreCategory,
  DiffItem,
  Part,
  ReportContext,
  Requirement,
  UpgradePath,
  Usage,
} from "../model/index.ts";
import { resolveParts } from "../catalog/index.ts";
import { sumCents } from "../money.ts";
import { auditBuild } from "./audit.ts";

type Normalization = ComparisonReport["normalization"];

/** 外围件决定「整机交付范围」，一方有、一方没有时不能直接比较整机口径。 */
const SCOPE_CATEGORIES: readonly Category[] = ["monitor", "keyboard_mouse", "os", "fan", "other"];

const CATEGORY_LABEL: Record<Category, string> = {
  cpu: "CPU",
  motherboard: "主板",
  gpu: "显卡",
  memory: "内存",
  storage: "硬盘",
  psu: "电源",
  cooler: "散热器",
  case: "机箱",
  monitor: "显示器",
  keyboard_mouse: "键鼠",
  fan: "风扇",
  os: "操作系统",
  other: "其他配件",
};

const CATEGORY_ORDER: readonly Category[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
  "monitor",
  "keyboard_mouse",
  "fan",
  "os",
  "other",
];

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

const CATEGORY_INDEX: Record<Category, number> = Object.fromEntries(
  CATEGORY_ORDER.map((c, i) => [c, i]),
) as Record<Category, number>;

/**
 * 用途 → 品类的基础关注度。
 *
 * 🚨 这不是性能评分，也不判断哪件“更好”；它只决定**差异的展示顺序**。
 * 例如游戏向先看显卡、剪辑向先看 CPU/内存/硬盘。所有事实性优劣仍来自
 * 两侧可核实的规格字段或审计结论。
 */
const USAGE_CATEGORY_WEIGHT: Record<Usage, Partial<Record<CoreCategory, number>>> = {
  gaming: {
    gpu: 100,
    cpu: 55,
    memory: 40,
    storage: 25,
    psu: 30,
    motherboard: 20,
    cooler: 15,
    case: 10,
  },
  esports: {
    gpu: 75,
    cpu: 85,
    memory: 45,
    storage: 20,
    psu: 25,
    motherboard: 20,
    cooler: 15,
    case: 10,
  },
  videoEditing: {
    gpu: 55,
    cpu: 90,
    memory: 85,
    storage: 80,
    psu: 30,
    motherboard: 25,
    cooler: 20,
    case: 15,
  },
  threeD: {
    gpu: 85,
    cpu: 80,
    memory: 75,
    storage: 55,
    psu: 30,
    motherboard: 25,
    cooler: 20,
    case: 15,
  },
  coding: {
    gpu: 30,
    cpu: 85,
    memory: 65,
    storage: 55,
    psu: 25,
    motherboard: 25,
    cooler: 15,
    case: 10,
  },
  aiInference: {
    gpu: 95,
    cpu: 60,
    memory: 80,
    storage: 55,
    psu: 35,
    motherboard: 25,
    cooler: 20,
    case: 15,
  },
  office: {
    gpu: 20,
    cpu: 50,
    memory: 45,
    storage: 45,
    psu: 20,
    motherboard: 20,
    cooler: 10,
    case: 10,
  },
  streaming: {
    gpu: 70,
    cpu: 75,
    memory: 50,
    storage: 45,
    psu: 30,
    motherboard: 20,
    cooler: 20,
    case: 10,
  },
};

const NEUTRAL_CATEGORY_WEIGHT: Record<CoreCategory, number> = {
  gpu: 60,
  cpu: 60,
  memory: 50,
  storage: 40,
  psu: 35,
  motherboard: 30,
  cooler: 20,
  case: 20,
};

const USAGE_LABEL: Record<Usage, string> = {
  gaming: "游戏",
  esports: "电竞",
  videoEditing: "视频剪辑",
  threeD: "三维制作",
  coding: "编程开发",
  aiInference: "AI 推理",
  office: "办公",
  streaming: "直播",
};

const CATEGORY_CONDITION: Record<CoreCategory, string> = {
  gpu: "游戏、三维或 AI 推理等更依赖显卡的场景",
  cpu: "视频剪辑、编译或模拟等更依赖 CPU 的场景",
  memory: "多任务、大型工程等更依赖内存容量与带宽的场景",
  storage: "需要更大存储容量或更频繁读写磁盘的场景",
  psu: "需要更多供电余量与升级空间的场景",
  motherboard: "需要更多扩展接口与平台升级空间的场景",
  cooler: "更重视散热能力与持续负载表现的场景",
  case: "更重视机箱空间、风道与后续扩展的场景",
};

type Favor = DiffItem["favors"];

interface Metric {
  key: string;
  label: string;
  a: unknown;
  b: unknown;
  favors: Favor;
  text: string;
}

function countByCategory(items: readonly BuildItem[]): Map<Category, number> {
  const counts = new Map<Category, number>();
  for (const it of items) {
    counts.set(it.category, (counts.get(it.category) ?? 0) + it.quantity);
  }
  return counts;
}

function categoryCount(counts: Map<Category, number>, category: Category): number {
  return counts.get(category) ?? 0;
}

/** 一方有、另一方没有的外围件 → 整机包含范围不一致。 */
function scopeBlockers(a: Build, b: Build): string[] {
  const ca = countByCategory(a.items);
  const cb = countByCategory(b.items);
  const out: string[] = [];
  for (const category of SCOPE_CATEGORIES) {
    const inA = categoryCount(ca, category) > 0;
    const inB = categoryCount(cb, category) > 0;
    if (inA === inB) continue;
    const label = CATEGORY_LABEL[category];
    out.push(
      `配置包含范围不一致：A ${inA ? "含" : "不含"}${label}，B ${inB ? "含" : "不含"}${label}。`,
    );
  }
  return out;
}

/** 同品类数量不同属于真实配置差异，必须显式说明，但不因此判为不可比。 */
function quantityAdjustments(a: Build, b: Build): string[] {
  const ca = countByCategory(a.items);
  const cb = countByCategory(b.items);
  const diffs = CATEGORY_ORDER.filter(
    (c) => !SCOPE_CATEGORIES.includes(c) && categoryCount(ca, c) !== categoryCount(cb, c),
  ).map((c) => `${CATEGORY_LABEL[c]} A×${categoryCount(ca, c)} / B×${categoryCount(cb, c)}`);
  if (diffs.length === 0) return [];
  return [`数量口径不同：${diffs.join("；")}。这是配置差异，比较时会逐项说明。`];
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function atomicUnitIdForItem(item: BuildItem, itemIndex: number): string {
  const bundleId =
    typeof item.bundleId === "string" && item.bundleId.trim() !== ""
      ? item.bundleId.trim()
      : null;
  return bundleId ?? `item:${itemIndex}`;
}

function priceSourceIds(build: Build): string[] {
  return distinct(
    build.items
      .filter((it) => it.priceCents !== null)
      .flatMap((it) => it.priceRefs.map((ref) => ref.sourceId)),
  );
}

function priceObservedAts(build: Build): string[] {
  return distinct(
    build.items
      .filter((it) => it.priceCents !== null)
      .flatMap((it) => it.priceRefs.map((ref) => ref.observedAt)),
  );
}

/** 价格信息是否足以支撑「总价比较」；不足时只给 adjustment，不影响规格比较。 */
function priceAdjustments(a: Build, b: Build): string[] {
  const out: string[] = [];
  const incomplete = !a.totalIsComplete || !b.totalIsComplete;
  if (incomplete) {
    out.push(
      `价格总额不完整（A totalIsComplete=${a.totalIsComplete}，B totalIsComplete=${b.totalIsComplete}）：` +
        "价格不可比；规格与兼容性仍可比较。",
    );
  }

  const pricedA = a.items.filter((it) => it.priceCents !== null);
  const pricedB = b.items.filter((it) => it.priceCents !== null);
  const refsMissing =
    pricedA.some((it) => it.priceRefs.length === 0) ||
    pricedB.some((it) => it.priceRefs.length === 0);
  if (!incomplete && refsMissing) {
    out.push("价格缺少调用方来源引用：价格不可比；规格仍可比较。");
  }

  for (const [label, build] of [
    ["A", a],
    ["B", b],
  ] as const) {
    const unitPrices = new Map<string, number>();
    let inconsistent = false;
    build.items.forEach((item, itemIndex) => {
      if (item.priceCents === null) return;
      const unitId = atomicUnitIdForItem(item, itemIndex);
      const existing = unitPrices.get(unitId);
      if (existing !== undefined && existing !== item.priceCents) {
        inconsistent = true;
      }
      unitPrices.set(unitId, item.priceCents);
    });
    const sum = sumCents([...unitPrices.values()]);
    if (inconsistent || sum !== build.knownTotalCents) {
      out.push(
        `${label} 的已知价格合计与原子结算单元求和不一致（合计 ${build.knownTotalCents} 分，逐单元 ${sum} 分）：` +
          "价格不可比，需先统一价格列口径。",
      );
    }
  }

  if (!incomplete && !refsMissing) {
    const sourceA = priceSourceIds(a);
    const sourceB = priceSourceIds(b);
    if (
      sourceA.length > 1 ||
      sourceB.length > 1 ||
      JSON.stringify(sourceA) !== JSON.stringify(sourceB)
    ) {
      out.push(
        `价格渠道不一致或混用（A：${sourceA.join("、") || "未获取"}；B：${sourceB.join("、") || "未获取"}）：` +
          "价格不可比；规格仍可比较。",
      );
    }
    const timeA = priceObservedAts(a);
    const timeB = priceObservedAts(b);
    if (timeA.length > 1 || timeB.length > 1 || JSON.stringify(timeA) !== JSON.stringify(timeB)) {
      out.push(
        `价格采集时间不一致或混用（A：${timeA.join("、") || "未获取"}；B：${timeB.join("、") || "未获取"}）：` +
          "价格不可比；规格仍可比较。",
      );
    }
  }

  return out;
}

function commercialTermsIn(build: Build): string[] {
  const text = [
    build.origin.rawText ?? "",
    build.origin.label ?? "",
    ...build.items.map((it) => it.rawText),
  ].join("\n");
  const out: string[] = [];
  // 一个概念只记一次：`含税` 必须吞掉更宽泛的 `税`，否则文案会出现「含税、税」。
  if (text.includes("不含税")) out.push("不含税");
  else if (text.includes("含税")) out.push("含税");
  else if (text.includes("税")) out.push("税");
  if (text.includes("包邮")) out.push("包邮");
  if (text.includes("运费") || text.includes("邮费")) out.push("运费");
  else if (text.includes("到付")) out.push("到付");
  return out;
}

function commercialAdjustment(a: Build, b: Build): string[] {
  const termsA = commercialTermsIn(a);
  const termsB = commercialTermsIn(b);
  if (termsA.length === 0 && termsB.length === 0) {
    return [
      "两份配置单均未声明税费/运费口径：税费/运费是否包含未知，价格不可直接比较；规格仍可比较。",
    ];
  }
  if (termsA.join("|") === termsB.join("|")) {
    return ["两份配置单都提到税费/运费，但未提供结构化金额；总价需人工核对。"];
  }
  return [
    `价格口径不一致：A ${termsA.length > 0 ? `提到${termsA.join("、")}` : "未提到税费/运费"}，` +
      `B ${termsB.length > 0 ? `提到${termsB.join("、")}` : "未提到税费/运费"}；总价不可直接比较。`,
  ];
}

function requirementAdjustment(requirement: Requirement | null): string[] {
  if (requirement !== null && Object.keys(requirement.usageWeights).length > 0) return [];
  return ["未提供用途需求或用途权重：按中性权重比较，结论不针对游戏/生产力等特定场景。"];
}

function usageWeights(requirement: Requirement | null): Partial<Record<Usage, number>> {
  if (requirement === null) return {};
  const positive = Object.entries(requirement.usageWeights).filter(
    (entry): entry is [Usage, number] => typeof entry[1] === "number" && entry[1] > 0,
  );
  const total = positive.reduce((n, [, w]) => n + w, 0);
  if (total <= 0) return {};
  return Object.fromEntries(positive.map(([u, w]) => [u, w / total]));
}

/** 品类对目标用途的影响权重（0–100，仅用于差异排序）。 */
function categoryImpact(category: CoreCategory, requirement: Requirement | null): number {
  const weights = usageWeights(requirement);
  if (Object.keys(weights).length === 0) return NEUTRAL_CATEGORY_WEIGHT[category];
  let score = 0;
  for (const [usage, weight] of Object.entries(weights) as Array<[Usage, number]>) {
    score += (USAGE_CATEGORY_WEIGHT[usage]?.[category] ?? 0) * weight;
  }
  return Math.round(score * 100) / 100;
}

function itemsOf(build: Build, category: Category): Array<{ item: BuildItem; index: number }> {
  return build.items.flatMap((item, index) =>
    item.category === category ? [{ item, index }] : [],
  );
}

function rawOf(part: Part | null, items: Array<{ item: BuildItem }>): string {
  if (part !== null) return `${part.brand} ${part.model}`.trim();
  if (items.length === 0) return "（无）";
  return items.map((x) => x.item.rawText).join(" + ");
}

function describeValue(v: unknown): string {
  if (v === null || v === undefined) return "未核实";
  if (Array.isArray(v)) return v.length === 0 ? "未核实" : v.join(" / ");
  return String(v);
}

function compareNumber(
  a: unknown,
  b: unknown,
  higherIsBetter: boolean,
  label: string,
  unit = "",
): Metric {
  if (typeof a !== "number" || typeof b !== "number") {
    return {
      key: label,
      label,
      a,
      b,
      favors: "unknown",
      text: `${label}：A ${describeValue(a)}，B ${describeValue(b)} —— 未核实，不能判定优劣。`,
    };
  }
  const favors: Favor = a === b ? "tie" : a > b === higherIsBetter ? "A" : "B";
  return {
    key: label,
    label,
    a,
    b,
    favors,
    text: `${label}：A ${a}${unit}，B ${b}${unit}。`,
  };
}

function compareText(a: unknown, b: unknown, label: string): Metric {
  if (typeof a !== "string" || typeof b !== "string") {
    return {
      key: label,
      label,
      a,
      b,
      favors: "unknown",
      text: `${label}：A ${describeValue(a)}，B ${describeValue(b)} —— 未核实，不能判定优劣。`,
    };
  }
  return {
    key: label,
    label,
    a,
    b,
    favors: a === b ? "tie" : "unknown",
    text: `${label}：A ${a}，B ${b}。`,
  };
}

function specValue(part: Part | null, field: string): unknown {
  if (part === null) return null;
  const specs = part.specs as unknown as Record<string, unknown>;
  return specs[field] ?? null;
}

function firstPartOf(
  build: Build,
  category: CoreCategory,
  resolved: Array<Part | null>,
): Part | null {
  const indexes = build.items.flatMap((it, i) => (it.category === category ? [i] : []));
  for (const i of indexes) {
    const p = resolved[i];
    if (p !== null) return p;
  }
  return null;
}

function summarizeMetrics(metrics: Metric[]): string {
  const unknown = metrics.filter((m) => m.favors === "unknown");
  if (unknown.length > 0) {
    return `${metrics.map((m) => m.text).join(" ")} 其中 ${unknown.length} 项未核实，不能判定优劣。`;
  }
  const aWins = metrics.filter((m) => m.favors === "A").length;
  const bWins = metrics.filter((m) => m.favors === "B").length;
  const ties = metrics.filter((m) => m.favors === "tie").length;
  return `${metrics.map((m) => m.text).join(" ")} 可判定项：A 占优 ${aWins} 项，B 占优 ${bWins} 项，持平 ${ties} 项。`;
}

function dominantFavor(metrics: Metric[]): Favor {
  if (metrics.some((m) => m.favors === "unknown")) return "unknown";
  const aWins = metrics.filter((m) => m.favors === "A").length;
  const bWins = metrics.filter((m) => m.favors === "B").length;
  if (aWins === 0 && bWins === 0) return "tie";
  if (aWins === bWins) return "unknown";
  return aWins > bWins ? "A" : "B";
}

function metricsForCategory(category: CoreCategory, pa: Part | null, pb: Part | null): Metric[] {
  switch (category) {
    case "gpu":
      return [
        compareText(specValue(pa, "chipset"), specValue(pb, "chipset"), "芯片"),
        compareNumber(specValue(pa, "vramGb"), specValue(pb, "vramGb"), true, "显存", "GB"),
        compareNumber(specValue(pa, "tdpW"), specValue(pb, "tdpW"), false, "功耗", "W"),
        compareNumber(specValue(pa, "lengthMm"), specValue(pb, "lengthMm"), false, "长度", "mm"),
      ];
    case "cpu":
      return [
        compareText(specValue(pa, "socket"), specValue(pb, "socket"), "插槽"),
        compareText(specValue(pa, "generation"), specValue(pb, "generation"), "代际"),
        compareNumber(specValue(pa, "cores"), specValue(pb, "cores"), true, "核心数"),
        compareNumber(specValue(pa, "threads"), specValue(pb, "threads"), true, "线程数"),
        compareNumber(specValue(pa, "tdpW"), specValue(pb, "tdpW"), false, "功耗", "W"),
      ];
    case "memory":
      return [
        compareText(specValue(pa, "memoryType"), specValue(pb, "memoryType"), "内存代际"),
        compareNumber(
          specValue(pa, "totalCapacityGb"),
          specValue(pb, "totalCapacityGb"),
          true,
          "总容量",
          "GB",
        ),
        compareNumber(specValue(pa, "kitCount"), specValue(pb, "kitCount"), true, "条数"),
        compareNumber(specValue(pa, "speedMts"), specValue(pb, "speedMts"), true, "频率", "MT/s"),
        compareNumber(specValue(pa, "casLatency"), specValue(pb, "casLatency"), false, "CAS 延迟"),
      ];
    case "storage":
      return [
        compareText(specValue(pa, "interface"), specValue(pb, "interface"), "接口"),
        compareNumber(specValue(pa, "capacityGb"), specValue(pb, "capacityGb"), true, "容量", "GB"),
        compareText(specValue(pa, "nand"), specValue(pb, "nand"), "闪存类型"),
        compareText(specValue(pa, "hasDram"), specValue(pb, "hasDram"), "独立缓存"),
      ];
    case "psu":
      return [
        compareNumber(specValue(pa, "wattageW"), specValue(pb, "wattageW"), true, "额定功率", "W"),
        compareText(specValue(pa, "efficiency"), specValue(pb, "efficiency"), "效率等级"),
        compareText(specValue(pa, "modular"), specValue(pb, "modular"), "模组类型"),
        compareText(specValue(pa, "connectors"), specValue(pb, "connectors"), "供电接口"),
      ];
    case "motherboard":
      return [
        compareText(specValue(pa, "socket"), specValue(pb, "socket"), "插槽"),
        compareText(specValue(pa, "chipset"), specValue(pb, "chipset"), "芯片组"),
        compareText(specValue(pa, "formFactor"), specValue(pb, "formFactor"), "板型"),
        compareNumber(specValue(pa, "memorySlots"), specValue(pb, "memorySlots"), true, "内存插槽"),
        compareNumber(specValue(pa, "m2Slots"), specValue(pb, "m2Slots"), true, "M.2 插槽"),
      ];
    case "cooler":
      return [
        compareText(specValue(pa, "type"), specValue(pb, "type"), "类型"),
        compareNumber(
          specValue(pa, "tdpRatingW"),
          specValue(pb, "tdpRatingW"),
          true,
          "解热能力",
          "W",
        ),
        compareNumber(specValue(pa, "heightMm"), specValue(pb, "heightMm"), false, "高度", "mm"),
        compareNumber(
          specValue(pa, "radiatorSizeMm"),
          specValue(pb, "radiatorSizeMm"),
          true,
          "冷排规格",
          "mm",
        ),
      ];
    case "case":
      return [
        compareNumber(
          specValue(pa, "maxGpuLengthMm"),
          specValue(pb, "maxGpuLengthMm"),
          true,
          "显卡限长",
          "mm",
        ),
        compareNumber(
          specValue(pa, "maxCoolerHeightMm"),
          specValue(pb, "maxCoolerHeightMm"),
          true,
          "散热限高",
          "mm",
        ),
        compareText(
          specValue(pa, "supportedFormFactors"),
          specValue(pb, "supportedFormFactors"),
          "支持板型",
        ),
        compareText(specValue(pa, "radiatorSupport"), specValue(pb, "radiatorSupport"), "冷排支持"),
      ];
  }
}

function hardCount(report: AuditReport): number {
  return report.violationGroups.hard.length;
}

function stableValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`)
    .join(",")}}`;
}

/**
 * 比较“同一件”时不能只看 variantKey：声明构造的瞬时 Part 都以 `declared:<index>`
 * 命名，左右两侧若直接比较会在规格不同时仍被误判为同一件。对瞬时 Part 比较
 * 确定性规格内容。
 */
function comparablePartIdentity(part: Part | null): string | null {
  if (part === null) return null;
  if (part.id.startsWith("declared:")) {
    return `declared:${stableValue(part.specs)}`;
  }
  return part.variantKey;
}

function buildDiffs(
  a: Build,
  b: Build,
  ctxA: ReportContext,
  ctxB: ReportContext,
  audits: { a: AuditReport; b: AuditReport },
): DiffItem[] {
  const resolvedA = resolveParts(a, ctxA.catalog, ctxA.now, ctxA.specObservations);
  const resolvedB = resolveParts(b, ctxB.catalog, ctxB.now, ctxB.specObservations);
  const diffs: DiffItem[] = [];

  for (const category of CORE_CATEGORIES) {
    const ia = itemsOf(a, category);
    const ib = itemsOf(b, category);
    if (ia.length === 0 && ib.length === 0) continue;
    const pa = firstPartOf(a, category, resolvedA.byItemIndex);
    const pb = firstPartOf(b, category, resolvedB.byItemIndex);
    const metrics = metricsForCategory(category, pa, pb);
    const impactWeight = categoryImpact(category, ctxA.requirement);

    const identical =
      pa !== null &&
      pb !== null &&
      comparablePartIdentity(pa) === comparablePartIdentity(pb) &&
      ia.reduce((n, x) => n + x.item.quantity, 0) === ib.reduce((n, x) => n + x.item.quantity, 0);
    if (identical) continue;

    const text = summarizeMetrics(metrics);
    diffs.push({
      category,
      itemAIndex: ia[0]?.index ?? null,
      itemBIndex: ib[0]?.index ?? null,
      impactWeight,
      summary: `${CATEGORY_LABEL[category]}：A ${rawOf(pa, ia)}；B ${rawOf(pb, ib)}。${text}`,
      favors: dominantFavor(metrics),
    });
  }

  if (hardCount(audits.a) !== hardCount(audits.b)) {
    diffs.push({
      category: "other",
      itemAIndex: null,
      itemBIndex: null,
      impactWeight: 1000,
      summary: `已确认硬伤数量：A ${hardCount(audits.a)} 条，B ${hardCount(audits.b)} 条。硬伤优先于性能差异。`,
      favors: hardCount(audits.a) < hardCount(audits.b) ? "A" : "B",
    });
  }

  return diffs.sort(
    (x, y) =>
      y.impactWeight - x.impactWeight ||
      CATEGORY_INDEX[x.category] - CATEGORY_INDEX[y.category] ||
      (x.itemAIndex ?? Number.MAX_SAFE_INTEGER) - (y.itemAIndex ?? Number.MAX_SAFE_INTEGER) ||
      (x.itemBIndex ?? Number.MAX_SAFE_INTEGER) - (y.itemBIndex ?? Number.MAX_SAFE_INTEGER) ||
      x.summary.localeCompare(y.summary),
  );
}

/** F2-01 主逻辑：只产出可比性说明，不做逐件差异或推荐。 */
export function normalizeComparison(
  a: Build,
  b: Build,
  requirement: Requirement | null,
  _now?: string,
): Normalization {
  const blockedBy = scopeBlockers(a, b);
  const adjustments = [
    ...quantityAdjustments(a, b),
    ...priceAdjustments(a, b),
    ...commercialAdjustment(a, b),
    ...requirementAdjustment(requirement),
  ];

  return {
    comparable: blockedBy.length === 0,
    adjustments,
    blockedBy: blockedBy.length > 0 ? blockedBy : null,
  };
}

function demandLabel(requirement: Requirement | null): string {
  if (requirement === null) return "中性用途权重";
  const positive = (Object.entries(requirement.usageWeights) as Array<[Usage, number]>)
    .filter(([, weight]) => typeof weight === "number" && weight > 0)
    .sort(([left], [right]) => left.localeCompare(right));
  if (positive.length === 0) return "未提供有效用途权重";
  const total = positive.reduce((sum, [, weight]) => sum + weight, 0);
  return positive
    .map(
      ([usage, weight]) =>
        `${USAGE_LABEL[usage] ?? usage} ${Math.round((weight / total) * 100)}%`,
    )
    .join("、");
}

function categoryLabels(diffs: readonly DiffItem[]): string[] {
  return [...new Set(diffs.map((diff) => CATEGORY_LABEL[diff.category]))];
}

function conditionForCategories(categories: readonly CoreCategory[]): string {
  if (categories.length === 0) return "以已核实规格与审计结论为准";
  return `若主要场景属于${categories.map((category) => CATEGORY_CONDITION[category]).join("，或")}`;
}

function reasonForDiffs(diffs: readonly DiffItem[]): string {
  return diffs.map((diff) => diff.summary).join(" ");
}

function decisiveDiffs(diffs: readonly DiffItem[], favor: "A" | "B"): CoreCategory[] {
  return diffs.flatMap((diff) =>
    diff.favors === favor && diff.category !== "other" ? [diff.category as CoreCategory] : [],
  );
}

function clearWinnerRecommendation(
  winner: "A" | "B",
  requirement: Requirement | null,
  reason: string,
): ConditionalRecommendation {
  return {
    hasClearWinner: true,
    branches: [
      {
        condition: `按当前需求（${demandLabel(requirement)}）且以已核实规格与审计结论为准`,
        choice: winner,
        reason,
      },
    ],
  };
}

function weightedLead(diffs: readonly DiffItem[]): { a: number; b: number } {
  return diffs.reduce(
    (sum, diff) => {
      if (diff.favors === "A") sum.a += diff.impactWeight;
      if (diff.favors === "B") sum.b += diff.impactWeight;
      return sum;
    },
    { a: 0, b: 0 },
  );
}

function buildRecommendation(
  normalization: Normalization,
  diffs: readonly DiffItem[],
  audits: { a: AuditReport; b: AuditReport },
  requirement: Requirement | null,
): ConditionalRecommendation {
  if (!normalization.comparable) {
    return {
      hasClearWinner: false,
      branches: [
        {
          condition: "若两份配置按整机同口径交付",
          choice: "neither",
          reason: `当前包含范围不一致，不能给出整机赢家：${
            normalization.blockedBy?.join("；") ?? "原因未获取"
          }`,
        },
      ],
    };
  }

  const hardA = hardCount(audits.a);
  const hardB = hardCount(audits.b);
  if (hardA !== hardB) {
    if (hardA === 0 || hardB === 0) {
      const winner = hardA === 0 ? "A" : "B";
      return clearWinnerRecommendation(
        winner,
        requirement,
        `A 已确认硬伤 ${hardA} 条，B 已确认硬伤 ${hardB} 条。硬伤会直接导致装不上或点不亮，优先于性能差异。`,
      );
    }
    const safer = hardA < hardB ? "A" : "B";
    return {
      hasClearWinner: false,
      branches: [
        {
          condition: "若两套都需要维修，只想优先看相对风险较少的一套",
          choice: safer,
          reason: `两套都有已确认硬伤（A ${hardA} 条，B ${hardB} 条），修复前都不建议直接购买；${safer} 的硬伤数量较少。`,
        },
      ],
    };
  }

  if (hardA > 0) {
    return {
      hasClearWinner: false,
      branches: [
        {
          condition: "若两套都先修复已确认硬伤后使用",
          choice: "neither",
          reason: `A、B 各有 ${hardA} 条已确认硬伤；在修复并重新体检前，不能给出购买赢家。`,
        },
      ],
    };
  }

  const aCategories = decisiveDiffs(diffs, "A");
  const bCategories = decisiveDiffs(diffs, "B");
  const unknownDiffs = diffs.filter((diff) => diff.favors === "unknown");
  const lead = weightedLead(diffs);

  if (unknownDiffs.length === 0 && lead.a !== lead.b) {
    const winner = lead.a > lead.b ? "A" : "B";
    const winnerCategories = winner === "A" ? aCategories : bCategories;
    return clearWinnerRecommendation(
      winner,
      requirement,
      `A、B 都没有已确认硬伤。按当前用途关注度加权，A 的有利差异权重为 ${lead.a}，B 为 ${lead.b}；` +
        `${winner} 的领先项集中在${
          categoryLabels(diffs.filter((diff) => diff.favors === winner)).join("、") ||
          winnerCategories.join("、")
        }。${reasonForDiffs(diffs.filter((diff) => diff.favors === winner))}`,
    );
  }

  const branches: ConditionalRecommendation["branches"] = [];
  if (aCategories.length > 0) {
    branches.push({
      condition: conditionForCategories(aCategories),
      choice: "A",
      reason: reasonForDiffs(diffs.filter((diff) => diff.favors === "A")),
    });
  }
  if (bCategories.length > 0) {
    branches.push({
      condition: conditionForCategories(bCategories),
      choice: "B",
      reason: reasonForDiffs(diffs.filter((diff) => diff.favors === "B")),
    });
  }
  if (unknownDiffs.length > 0) {
    branches.push({
      condition: `若能补齐${categoryLabels(unknownDiffs).join("、")}的未核实规格后重新比较`,
      choice: "neither",
      reason: `${categoryLabels(unknownDiffs).join(
        "、",
      )}存在未核实字段；这些项不能按持平处理，补齐前不能给出确定赢家。`,
    });
  }
  if (branches.length === 0) {
    branches.push({
      condition: "若两套的成交价、售后与质保条件也相同",
      choice: "neither",
      reason: "已核实规格与审计结论没有形成可判定的差异，现有数据无法区分哪套更合适。",
    });
  }

  return { hasClearWinner: false, branches };
}

function displaySpec(part: Part | null, field: string, unit = ""): string {
  const value = specValue(part, field);
  if (value === null || value === undefined || value === "") return "未核实";
  if (Array.isArray(value)) return value.length === 0 ? "未核实" : value.join(" / ");
  return `${String(value)}${unit}`;
}

function cpuUpgradeDependencies(
  aResolved: Array<Part | null>,
  bResolved: Array<Part | null>,
  a: Build,
  b: Build,
): string[] {
  const currentMotherboard = firstPartOf(a, "motherboard", aResolved);
  const targetCpu = firstPartOf(b, "cpu", bResolved);
  const targetMotherboard = firstPartOf(b, "motherboard", bResolved);
  const currentSocket = specValue(currentMotherboard, "socket");
  const targetSocket = specValue(targetCpu, "socket");
  const currentBoard = `A 当前主板插槽 ${displaySpec(currentMotherboard, "socket")}`;
  const targetProcessor = `B CPU 插槽 ${displaySpec(targetCpu, "socket")}`;
  const motherboard =
    typeof currentSocket === "string" && typeof targetSocket === "string"
      ? currentSocket === targetSocket
        ? `主板：${currentBoard}，${targetProcessor}；插槽相同可沿用，但需核对供电与厂商 CPU 支持列表。`
        : `主板：${currentBoard}，${targetProcessor}；插槽不同，必须同步更换主板。`
      : `主板：${currentBoard}，${targetProcessor}；插槽未核实，不能确认现主板能否沿用。`;
  const generation = displaySpec(targetCpu, "generation");
  const keepCurrentMotherboard =
    typeof currentSocket === "string" &&
    typeof targetSocket === "string" &&
    currentSocket === targetSocket &&
    currentMotherboard !== null;
  const biosMotherboard = keepCurrentMotherboard ? currentMotherboard : targetMotherboard;
  const biosMotherboardLabel = keepCurrentMotherboard ? "A 当前主板" : "B 主板";
  const bios =
    biosMotherboard === null
      ? `BIOS：${biosMotherboardLabel}未匹配，无法确认是否已支持目标 CPU；购买前需向卖家核实。`
      : `BIOS：确认 ${biosMotherboardLabel}已支持目标 CPU（代际 ${generation}）；不确认时要求卖家预刷并提供点亮证明。`;
  return [motherboard, bios];
}

function gpuUpgradeDependencies(
  aResolved: Array<Part | null>,
  bResolved: Array<Part | null>,
  a: Build,
  b: Build,
): string[] {
  const currentPsu = firstPartOf(a, "psu", aResolved);
  const currentCase = firstPartOf(a, "case", aResolved);
  const targetGpu = firstPartOf(b, "gpu", bResolved);
  return [
    `电源：A 当前电源额定功率 ${displaySpec(currentPsu, "wattageW", "W")}；` +
      `B 显卡功耗 ${displaySpec(targetGpu, "tdpW", "W")}、供电接口 ${displaySpec(
        targetGpu,
        "powerConnectors",
      )}；需按整机峰值功耗与接口重新核对，必要时同步换电源。`,
    `机箱：A 当前机箱显卡限长 ${displaySpec(currentCase, "maxGpuLengthMm", "mm")}；` +
      `B 显卡长度 ${displaySpec(targetGpu, "lengthMm", "mm")}；需确认安装空间，不足时同步换机箱。`,
  ];
}

function upgradeDependencies(
  category: CoreCategory,
  aResolved: Array<Part | null>,
  bResolved: Array<Part | null>,
  a: Build,
  b: Build,
): string[] {
  switch (category) {
    case "cpu":
      return cpuUpgradeDependencies(aResolved, bResolved, a, b);
    case "gpu":
      return gpuUpgradeDependencies(aResolved, bResolved, a, b);
    case "memory": {
      const currentMotherboard = firstPartOf(a, "motherboard", aResolved);
      const targetMemory = firstPartOf(b, "memory", bResolved);
      return [
        `主板：A 主板内存类型 ${displaySpec(currentMotherboard, "memoryType")}；` +
          `B 内存类型 ${displaySpec(targetMemory, "memoryType")}；不同类型时需同步换主板与 CPU 平台。`,
      ];
    }
    case "motherboard": {
      const currentCpu = firstPartOf(a, "cpu", aResolved);
      const currentMemory = firstPartOf(a, "memory", aResolved);
      const currentCase = firstPartOf(a, "case", aResolved);
      const targetMotherboard = firstPartOf(b, "motherboard", bResolved);
      return [
        `CPU：B 主板插槽 ${displaySpec(targetMotherboard, "socket")}，A CPU 插槽 ${displaySpec(
          currentCpu,
          "socket",
        )}；确认插槽一致。`,
        `内存：B 主板内存类型 ${displaySpec(targetMotherboard, "memoryType")}，A 内存类型 ${displaySpec(
          currentMemory,
          "memoryType",
        )}；确认代际与插槽数量一致。`,
        `机箱：B 主板板型 ${displaySpec(targetMotherboard, "formFactor")}，A 机箱支持 ${displaySpec(
          currentCase,
          "supportedFormFactors",
        )}；确认机箱可安装。`,
      ];
    }
    case "storage": {
      const currentMotherboard = firstPartOf(a, "motherboard", aResolved);
      const targetStorage = firstPartOf(b, "storage", bResolved);
      return [
        `主板：B 硬盘接口 ${displaySpec(targetStorage, "interface")}；A 主板 M.2 插槽 ${displaySpec(
          currentMotherboard,
          "m2Slots",
        )}，需确认对应 M.2/SATA 接口可用。`,
      ];
    }
    case "psu": {
      const currentGpu = firstPartOf(a, "gpu", aResolved);
      const targetPsu = firstPartOf(b, "psu", bResolved);
      return [
        `显卡供电：B 电源接口 ${displaySpec(targetPsu, "connectors")}；A 显卡需要 ${displaySpec(
          currentGpu,
          "powerConnectors",
        )}；确认线材与接口匹配。`,
      ];
    }
    case "cooler": {
      const currentCpu = firstPartOf(a, "cpu", aResolved);
      const currentCase = firstPartOf(a, "case", aResolved);
      const targetCooler = firstPartOf(b, "cooler", bResolved);
      return [
        `CPU：B 散热器支持插槽 ${displaySpec(targetCooler, "supportedSockets")}；A CPU 插槽 ${displaySpec(
          currentCpu,
          "socket",
        )}；确认扣具兼容。`,
        `机箱：B 散热器高度 ${displaySpec(targetCooler, "heightMm", "mm")}、冷排 ${displaySpec(
          targetCooler,
          "radiatorSizeMm",
          "mm",
        )}；A 机箱限高 ${displaySpec(
          currentCase,
          "maxCoolerHeightMm",
          "mm",
        )}、冷排支持 ${displaySpec(currentCase, "radiatorSupport", "mm")}；确认安装空间。`,
      ];
    }
    case "case": {
      const currentMotherboard = firstPartOf(a, "motherboard", aResolved);
      const currentGpu = firstPartOf(a, "gpu", aResolved);
      const targetCase = firstPartOf(b, "case", bResolved);
      return [
        `主板：B 机箱支持板型 ${displaySpec(targetCase, "supportedFormFactors")}；A 主板板型 ${displaySpec(
          currentMotherboard,
          "formFactor",
        )}；确认可安装。`,
        `显卡：B 机箱显卡限长 ${displaySpec(targetCase, "maxGpuLengthMm", "mm")}；A 显卡长度 ${displaySpec(
          currentGpu,
          "lengthMm",
          "mm",
        )}；确认可安装。`,
      ];
    }
  }
}

function directPriceDelta(
  aItems: Array<{ item: BuildItem }>,
  bItems: Array<{ item: BuildItem }>,
): number | null {
  if (aItems.length !== 1 || bItems.length !== 1) return null;
  if (aItems[0].item.quantity !== 1 || bItems[0].item.quantity !== 1) return null;
  const priceA = aItems[0].item.priceCents;
  const priceB = bItems[0].item.priceCents;
  if (priceA === null || priceB === null) {
    return null;
  }
  return priceB - priceA;
}

function isSameCategorySelection(
  aItems: Array<{ item: BuildItem }>,
  bItems: Array<{ item: BuildItem }>,
  partA: Part | null,
  partB: Part | null,
): boolean {
  if (aItems.length === 0 || bItems.length === 0) return false;
  const quantityA = aItems.reduce((sum, entry) => sum + entry.item.quantity, 0);
  const quantityB = bItems.reduce((sum, entry) => sum + entry.item.quantity, 0);
  if (quantityA !== quantityB) return false;
  if (partA !== null && partB !== null) {
    return comparablePartIdentity(partA) === comparablePartIdentity(partB);
  }
  if (partA === null && partB === null) return rawOf(partA, aItems) === rawOf(partB, bItems);
  return false;
}

function buildUpgradePaths(
  a: Build,
  b: Build,
  ctxA: ReportContext,
  ctxB: ReportContext,
): UpgradePath[] {
  const resolvedA = resolveParts(a, ctxA.catalog, ctxA.now, ctxA.specObservations);
  const resolvedB = resolveParts(b, ctxB.catalog, ctxB.now, ctxB.specObservations);
  const paths: UpgradePath[] = [];

  for (const category of CORE_CATEGORIES) {
    const aItems = itemsOf(a, category);
    const bItems = itemsOf(b, category);
    if (aItems.length === 0 && bItems.length === 0) continue;
    const partA = firstPartOf(a, category, resolvedA.byItemIndex);
    const partB = firstPartOf(b, category, resolvedB.byItemIndex);
    if (isSameCategorySelection(aItems, bItems, partA, partB)) continue;

    const costDeltaCents = directPriceDelta(aItems, bItems);
    paths.push({
      from: `A ${CATEGORY_LABEL[category]}：${rawOf(partA, aItems)}`,
      to: `B ${CATEGORY_LABEL[category]}：${rawOf(partB, bItems)}`,
      costDeltaCents,
      dependentChanges: upgradeDependencies(
        category,
        resolvedA.byItemIndex,
        resolvedB.byItemIndex,
        a,
        b,
      ),
      note:
        costDeltaCents === null
          ? "直接差价未计算：该品类至少一侧价格不完整，或数量不是可直接相减的单件；连带更换、线材与人工费用也未计入。"
          : "差价只含 A→B 的直接换件，按用户提供的价格计算；连带更换、线材与人工费用未计入。",
    });
  }

  return paths;
}

/** F2 完整分析结果：同一轮审计同时支撑报告与三层投影，避免重复计算。 */
export interface ComparisonAnalysis {
  report: ComparisonReport;
  audits: {
    a: AuditReport;
    b: AuditReport;
  };
}

/**
 * 一次计算比较报告与两侧审计，供插件同时投影结论/数据/依据三层。
 *
 * A/B 的规格观察不能共享同一个 `specObservations` 数组，否则同字段证据会串到另一侧。
 * 兼容旧调用：省略 ctxB 时两侧仍使用同一个上下文。
 */
export function analyzeComparison(
  a: Build,
  b: Build,
  ctxA: ReportContext,
  ctxB: ReportContext = ctxA,
): ComparisonAnalysis {
  const normalization = normalizeComparison(a, b, ctxA.requirement, ctxA.now);
  const audits = {
    a: auditBuild(a, ctxA),
    b: auditBuild(b, ctxB),
  };
  const diffs = buildDiffs(a, b, ctxA, ctxB, audits);
  const report: ComparisonReport = {
    buildA: a,
    buildB: b,
    normalization,
    diffs,
    recommendation: buildRecommendation(normalization, diffs, audits, ctxA.requirement),
    upgradePath: buildUpgradePaths(a, b, ctxA, ctxB),
  };
  return { report, audits };
}

/** F2 比较入口（契约 §9 冻结签名）。 */
export function compareBuilds(a: Build, b: Build, ctx: ReportContext): ComparisonReport {
  return analyzeComparison(a, b, ctx).report;
}
