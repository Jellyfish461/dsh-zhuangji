/**
 * CoverageGap 收集器的行为测试。
 * T-0.2（契约 v1.5 appliesWhen）：规则声明的「不适用」不得记成「数据缺失」假缺口；
 * R10（风冷限高）与 R11（水冷冷排）按 cooler.type 分流。
 */

import { describe, expect, it } from "vitest";

import type {
  Build,
  BuildItem,
  Catalog,
  CoverageGap,
  Part,
  PartSpecs,
} from "../src/model/index.ts";
import { resolveParts } from "../src/catalog/index.ts";
import { collectCoverageGaps } from "../src/report/gaps.ts";
import { derivedRules } from "../src/rules/derived/index.ts";
import { evaluateRules } from "../src/rules/engine.ts";

const TS = "2026-10-09T00:00:00+08:00";

function makePart(id: string, specs: PartSpecs): Part {
  return {
    id,
    category: specs.kind === "extra" ? "other" : specs.kind,
    variantKey: `${id}-vk`,
    brand: "TestBrand",
    brandKey: "testbrand",
    model: id,
    modelKey: id,
    aliases: [id],
    specs,
    lifecycle: "current",
    releaseYear: 2025,
    evidenceIds: [],
    // authority 省略 → unknown → 按最低处理（H 级依赖的字段会产出 lowAuthority 记账）
    sources: [{ sourceId: "user-input", url: null, fetchedAt: TS, grade: "E1" }],
    updatedAt: TS,
  };
}

function item(category: BuildItem["category"], partId: string, rawText: string): BuildItem {
  return {
    category,
    quantity: 1,
    partId,
    rawText,
    matchConfidence: "exact",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
  };
}

const cpu = makePart("g-cpu", {
  kind: "cpu",
  socket: "AM5",
  cores: 8,
  threads: 16,
  baseClockGhz: 4.7,
  boostClockGhz: 5.2,
  tdpW: 120,
  pl2W: 162,
  hasIgpu: true,
  memoryTypes: ["DDR5"],
  maxMemoryMts: 5600,
  pcieVersion: 5,
  pcieLanes: 24,
  generation: "Zen5",
});

const mb = makePart("g-mb", {
  kind: "motherboard",
  socket: "AM5",
  chipset: "B650",
  formFactor: "ATX",
  memoryType: "DDR5",
  memorySlots: 4,
  maxMemoryMts: 7200,
  vrmPhases: null,
  m2Slots: 2,
  sataPorts: 4,
  hasFrontUsbC: true,
  biosMinCpuGeneration: null,
});

const mem = makePart("g-mem", {
  kind: "memory",
  memoryType: "DDR5",
  totalCapacityGb: 32,
  kitCount: 2,
  perStickGb: 16,
  speedMts: 6000,
  casLatency: 30,
  rank: null,
  voltage: null,
  expoProfile: true,
  xmpProfile: false,
});

const caseNoLimits = makePart("g-case", {
  kind: "case",
  supportedFormFactors: ["ATX", "MATX"],
  maxGpuLengthMm: 320,
  // 以下三个字段按契约 v1.3 本应可空（fixture 即以 null 注入）；类型声明仍为非空，
  // 与既有测试一致用 as 投影，运行时由 pick() 防卫。
  maxCoolerHeightMm: null, // 刻意缺失：用于观察谁会来记这条缺口
  radiatorSupport: null, // 刻意缺失：同上
  fanSlots: null,
  includedFans: null,
  frontUsbC: false,
} as unknown as PartSpecs);

const coolerAio = makePart("g-cooler-aio", {
  kind: "cooler",
  type: "aio",
  tdpRatingW: 300,
  heightMm: null, // 水冷本就没有风冷高度
  radiatorSizeMm: 360,
  supportedSockets: ["AM5", "LGA1851"],
  noiseDb: null,
});

const coolerAir = makePart("g-cooler-air", {
  kind: "cooler",
  type: "air",
  tdpRatingW: 250,
  heightMm: 165,
  radiatorSizeMm: null, // 风冷本就没有冷排
  supportedSockets: ["AM5", "LGA1851"],
  noiseDb: null,
});

const coolerUnknownType = makePart("g-cooler-unknown", {
  kind: "cooler",
  type: null, // 类型未知：不能断定 R10/R11 谁适用
  tdpRatingW: 250,
  heightMm: null,
  radiatorSizeMm: null,
  supportedSockets: ["AM5", "LGA1851"],
  noiseDb: null,
} as unknown as PartSpecs);

function makeBuild(parts: Array<{ category: BuildItem["category"]; part: Part }>): Build {
  return {
    id: "build-gaps-test",
    items: parts.map(({ category, part }) => item(category, part.id, part.model)),
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userManual", rawText: null, label: null },
    createdAt: TS,
  };
}

function makeCatalog(parts: Part[]): Catalog {
  return {
    version: "test",
    updatedAt: TS,
    parts,
    byId: new Map(parts.map((p) => [p.id, p])),
    byVariantKey: new Map(parts.map((p) => [p.variantKey, p])),
  };
}

function gapsFor(parts: Array<{ category: BuildItem["category"]; part: Part }>): string {
  return gapsListFor(parts)
    .map((g) => g.description)
    .join("\n");
}

function gapsListFor(parts: Array<{ category: BuildItem["category"]; part: Part }>): CoverageGap[] {
  const build = makeBuild(parts);
  const catalog = makeCatalog(parts.map((p) => p.part));
  const resolved = resolveParts(build, catalog);
  return collectCoverageGaps(build, resolved, derivedRules);
}

describe("T-0.2 · appliesWhen 过滤「不适用」的假缺口", () => {
  it("水冷配置：不产出 cooler.heightMm / case.maxCoolerHeightMm 缺口（风冷限高不适用于水冷）", () => {
    const text = gapsFor([
      { category: "cpu", part: cpu },
      { category: "motherboard", part: mb },
      { category: "memory", part: mem },
      { category: "cooler", part: coolerAio },
      { category: "case", part: caseNoLimits },
    ]);
    expect(text).not.toContain("cooler.heightMm");
    expect(text).not.toContain("case.maxCoolerHeightMm");
    // 水冷真正相关的缺口仍在：机箱冷排支持缺失
    expect(text).toContain("case.radiatorSupport");
  });

  it("风冷配置：不产出 case.radiatorSupport 缺口（冷排检查不适用于风冷），高度缺口保留", () => {
    const text = gapsFor([
      { category: "cpu", part: cpu },
      { category: "motherboard", part: mb },
      { category: "memory", part: mem },
      { category: "cooler", part: coolerAir },
      { category: "case", part: caseNoLimits },
    ]);
    expect(text).not.toContain("case.radiatorSupport");
    expect(text).not.toContain("cooler.radiatorSizeMm");
    // 风冷真正相关的缺口仍在
    expect(text).toContain("cooler.heightMm");
    expect(text).toContain("case.maxCoolerHeightMm");
  });

  it("散热器类型未知：R10/R11 都不能被排除 → cooler.type 缺失被如实记账（不静默跳过）", () => {
    const text = gapsFor([
      { category: "cpu", part: cpu },
      { category: "motherboard", part: mb },
      { category: "memory", part: mem },
      { category: "cooler", part: coolerUnknownType },
      { category: "case", part: caseNoLimits },
    ]);
    expect(text).toContain("cooler.type");
  });
});

describe("T-0.3 · lowAuthority 缺口聚合", () => {
  // 全字段有值的一份配置（authority 省略 → unknown → 按最低处理）：
  // 每条 H 级规则依赖的字段都会命中「仅 S3/unknown 来源」，聚合后必须只剩一条。
  const caseFull = makePart("g-case-full", {
    kind: "case",
    supportedFormFactors: ["ATX", "MATX"],
    maxGpuLengthMm: 320,
    maxCoolerHeightMm: 160,
    radiatorSupport: [240, 360],
    fanSlots: 6,
    includedFans: 3,
    frontUsbC: false,
  });

  const fullBuild = [
    { category: "cpu" as const, part: cpu },
    { category: "motherboard" as const, part: mb },
    { category: "memory" as const, part: mem },
    { category: "cooler" as const, part: coolerAio },
    { category: "case" as const, part: caseFull },
  ];

  it("全部字段有值时，lowAuthoritySpec 恰好 1 条（而非每字段一条）", () => {
    const gaps = gapsListFor(fullBuild);
    const low = gaps.filter((g) => g.kind === "lowAuthoritySpec");
    expect(low).toHaveLength(1);
  });

  it("聚合缺口的 description 列出全部受影响字段与规则名，remediation 指向品牌官网", () => {
    const gaps = gapsListFor(fullBuild);
    const low = gaps.find((g) => g.kind === "lowAuthoritySpec");
    expect(low).toBeDefined();
    const d = low?.description ?? "";
    expect(d).toContain("cpu.socket");
    expect(d).toContain("mb.socket");
    expect(d).toContain("cooler.supportedSockets");
    expect(d).toContain("cpu.mb.socket-match");
    expect(low?.remediation).toContain("官网");
  });

  it("affectedItemIndexes 是各条目并集（覆盖 cpu/mb/mem/cooler/case 五项）", () => {
    const gaps = gapsListFor(fullBuild);
    const low = gaps.find((g) => g.kind === "lowAuthoritySpec");
    const idx = low?.affectedItemIndexes ?? [];
    expect(idx).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("T-0.4 · sourceUnavailable 拆分为 partAbsent / specMissing", () => {
  // 只有 cpu/mb/mem：gpu、psu、case 等品类整体缺件 → 用户侧缺口
  const incomplete = [
    { category: "cpu" as const, part: cpu },
    { category: "motherboard" as const, part: mb },
    { category: "memory" as const, part: mem },
  ];

  it("品类缺件 → partAbsent，remediation 面向用户（补输入，不是我们补数据）", () => {
    const gaps = gapsListFor(incomplete);
    const absent = gaps.filter((g) => g.kind === "partAbsent");
    expect(absent.length).toBeGreaterThan(0);
    // 严重度不同的多个品类（显卡/机箱/电源）都缺 → 每个品类各自记账
    const text = absent.map((g) => g.description).join("\n");
    expect(text).toContain("显卡");
    expect(text).toContain("机箱");
    expect(text).toContain("电源");
    for (const g of absent) {
      expect(g.remediation).toContain("配置单");
    }
  });

  it("规格字段未提供 → specMissing（不再按 H/S 分流），remediation 指向官网核对", () => {
    // 风冷 + 机箱限高为 null：R10（H 级）依赖的 case.maxCoolerHeightMm 缺失
    const gaps = gapsListFor([
      ...incomplete,
      { category: "cooler", part: coolerAir },
      { category: "case", part: caseNoLimits },
    ]);
    const missing = gaps.find(
      (g) => g.kind === "specMissing" && g.description.includes("case.maxCoolerHeightMm"),
    );
    expect(missing).toBeDefined();
    expect(missing?.remediation).toContain("品牌官网");
    expect(missing?.remediation).toContain("官网");
  });

  it("任何情况下都不再产生废弃的 sourceUnavailable", () => {
    const all = [
      ...gapsListFor(incomplete),
      ...gapsListFor([
        ...incomplete,
        { category: "cooler", part: coolerAir },
        { category: "case", part: caseNoLimits },
      ]),
    ];
    expect(all.every((g) => g.kind !== "sourceUnavailable")).toBe(true);
  });
});

describe("T-0.2 · 引擎侧：不适用的规则不求值", () => {
  const base = [
    { category: "cpu" as const, part: cpu },
    { category: "motherboard" as const, part: mb },
    { category: "memory" as const, part: mem },
  ];

  function violationsFor(coolerPart: Part, casePart: Part): string[] {
    const build = makeBuild([
      ...base,
      { category: "cooler", part: coolerPart },
      { category: "case", part: casePart },
    ]);
    const catalog = makeCatalog([cpu, mb, mem, coolerPart, casePart]);
    return evaluateRules(build, resolveParts(build, catalog), derivedRules, {
      requirement: null,
      platformTable: { version: "none", platforms: {} },
      now: TS,
    }).map((v) => v.ruleId);
  }

  it("风冷 165mm > 机箱限高 160mm → cooler.case-height 仍命中", () => {
    const tallCase = makePart("g-case-160", {
      ...caseNoLimits.specs,
      kind: "case",
      maxCoolerHeightMm: 160,
    } as PartSpecs);
    expect(violationsFor(coolerAir, tallCase)).toContain("cooler.case-height");
  });

  it("水冷（heightMm 为 null）→ cooler.case-height 不命中也不崩溃", () => {
    const tallCase = makePart("g-case-160", {
      ...caseNoLimits.specs,
      kind: "case",
      maxCoolerHeightMm: 160,
    } as PartSpecs);
    expect(violationsFor(coolerAio, tallCase)).not.toContain("cooler.case-height");
  });
});

describe("T-0.7 · R12 未知即提醒（缺 tdpRatingW 时给可执行指引，而非通用话术）", () => {
  const coolerNoRating = makePart("g-cooler-norating", {
    kind: "cooler",
    type: "aio",
    tdpRatingW: null, // 实测：真实库里 1082/1082 都是 null
    heightMm: null,
    radiatorSizeMm: 360,
    supportedSockets: ["AM5", "LGA1851"],
    noiseDb: null,
  } as unknown as PartSpecs);

  it("缺口文案包含核实指引（PL2/风道/自行确认），且不再是「会随后续数据版本补齐」", () => {
    const gaps = gapsListFor([
      { category: "cpu", part: cpu },
      { category: "motherboard", part: mb },
      { category: "memory", part: mem },
      { category: "cooler", part: coolerNoRating },
      { category: "case", part: caseNoLimits },
    ]);
    const gap = gaps.find(
      (g) => g.kind === "specMissing" && g.description.includes("cooler.tdpRatingW"),
    );
    expect(gap).toBeDefined();
    expect(gap?.remediation).toContain("PL2");
    expect(gap?.remediation).toContain("自行确认");
    // 这个字段永远补不上，所以不能说"会随后续数据版本补齐"
    expect(gap?.remediation).not.toContain("会随后续数据版本补齐");
  });

  it("缺 tdpRatingW 不产生任何违规（缺数据是我们的缺口，不是用户配置的缺陷）", () => {
    const build = makeBuild([
      { category: "cpu", part: cpu },
      { category: "motherboard", part: mb },
      { category: "memory", part: mem },
      { category: "cooler", part: coolerNoRating },
      { category: "case", part: caseNoLimits },
    ]);
    const catalog = makeCatalog([cpu, mb, mem, coolerNoRating, caseNoLimits]);
    const ids = evaluateRules(build, resolveParts(build, catalog), derivedRules, {
      requirement: null,
      platformTable: { version: "none", platforms: {} },
      now: TS,
    }).map((v) => v.ruleId);
    expect(ids).not.toContain("cooler.tdp-adequate");
  });
});
