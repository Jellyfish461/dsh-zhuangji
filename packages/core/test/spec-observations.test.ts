/**
 * 契约 v1.8 / R2：运行时规格观测（T9–T11）+ 观测校验闸。
 */

import { describe, expect, it } from "vitest";

import type {
  Build,
  BuildItem,
  Catalog,
  Part,
  PartSpecs,
  SpecObservationInput,
} from "../src/model/index.ts";
import { resolveParts } from "../src/catalog/index.ts";
import {
  sourceQuoteContainsValue,
  validateSpecObservations,
} from "../src/catalog/spec-observations.ts";
import { collectCoverageGaps } from "../src/report/gaps.ts";
import { derivedRules } from "../src/rules/derived/index.ts";
import { evaluateRules } from "../src/rules/engine.ts";

const TS = "2026-10-19T00:00:00+08:00";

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
    sources: [
      { sourceId: "test", url: null, fetchedAt: TS, grade: "E1", authority: "S1-official" },
    ],
    updatedAt: TS,
  };
}

function item(
  category: BuildItem["category"],
  partId: string | null,
  rawText: string,
  declared?: NonNullable<BuildItem["declared"]>,
): BuildItem {
  return {
    category,
    quantity: 1,
    partId,
    rawText,
    matchConfidence: partId === null ? "none" : "exact",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
    ...(declared ? { declared } : {}),
  };
}

const cpu = makePart("o-cpu", {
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

const gpu = makePart("o-gpu", {
  kind: "gpu",
  chipset: "GeForce RTX 4070",
  vramGb: 12,
  vramType: "GDDR6X",
  lengthMm: 300,
  thicknessSlots: 2,
  powerConnectors: ["8pin x 1"],
  tdpW: 200,
  peakPowerW: null,
  pcieVersion: 4,
  pcieLanes: 16,
});

const mb = makePart("o-mb", {
  kind: "motherboard",
  socket: "AM5",
  chipset: "B650",
  formFactor: "ATX",
  memoryType: "DDR5",
  memorySlots: 4,
  maxMemoryMts: 6400,
  vrmPhases: null,
  m2Slots: 2,
  sataPorts: 4,
  hasFrontUsbC: true,
  biosMinCpuGeneration: null,
});

function makeCatalog(parts: Part[]): Catalog {
  return {
    version: "test",
    updatedAt: TS,
    parts,
    byId: new Map(parts.map((p) => [p.id, p])),
    byVariantKey: new Map(parts.map((p) => [p.variantKey, p])),
  };
}

function makeBuild(items: BuildItem[]): Build {
  return {
    id: "obs-test",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userManual", rawText: null, label: null },
    createdAt: TS,
  };
}

const ctx = { requirement: null, platformTable: { version: "none", platforms: {} }, now: TS };

const obs = (over: Partial<SpecObservationInput> = {}): SpecObservationInput => ({
  itemIndex: 0,
  field: "lengthMm",
  value: 336,
  authority: "S1-official",
  sourceId: "official",
  sourceUrl: "https://example.com/spec",
  sourceQuote: "尺寸：336 × 145 × 62 mm",
  fetchedAt: TS,
  ...over,
});

describe("观测校验闸（P5：非法观测不进入判定链，且不被静默丢弃）", () => {
  const build = makeBuild([item("gpu", null, "RTX 5080", { chipset: "rtx5080" })]);

  it("合法观测被接受", () => {
    const r = validateSpecObservations(build, [obs()]);
    expect(r.accepted).toHaveLength(1);
    expect(r.rejected).toHaveLength(0);
  });

  it("没有逐字引用 → 拒绝", () => {
    const r = validateSpecObservations(build, [obs({ sourceQuote: "  " })]);
    expect(r.accepted).toHaveLength(0);
    expect(r.rejected[0]?.reason).toContain("sourceQuote");
  });

  it("搜索结果页 → 拒绝", () => {
    const r = validateSpecObservations(build, [
      obs({ sourceUrl: "https://www.bing.com/search?q=x" }),
    ]);
    expect(r.rejected[0]?.reason).toContain("搜索");
  });

  it("长度 30mm 这类离谱值 → 拒绝（范围校验）", () => {
    const r = validateSpecObservations(build, [obs({ value: 30 })]);
    expect(r.rejected[0]?.reason).toContain("合理范围");
  });

  it("字段不属于该品类 → 拒绝", () => {
    const r = validateSpecObservations(build, [obs({ field: "wattageW" })]);
    expect(r.rejected[0]?.reason).toContain("不属于品类");
  });

  it("itemIndex 越界 → 拒绝", () => {
    const r = validateSpecObservations(build, [obs({ itemIndex: 5 })]);
    expect(r.rejected[0]?.reason).toContain("越界");
  });

  it("sourceQuote 不包含被观测值 → 拒绝（引用必须逐字自证）", () => {
    const r = validateSpecObservations(build, [
      obs({ value: 336, sourceQuote: "尺寸：330 × 145 × 62 mm" }),
    ]);

    expect(r.accepted).toHaveLength(0);
    expect(r.rejected[0]?.reason).toContain("sourceQuote 未包含被观测值 336");
  });

  it("硬盘 pcieVersion 属于可观测字段 → 接受", () => {
    const storageBuild = makeBuild([
      item("storage", null, "Kingston NV3 1TB", { interface: "NVMe", capacityGb: 1000 }),
    ]);
    const r = validateSpecObservations(storageBuild, [
      obs({
        field: "pcieVersion",
        value: 4,
        sourceQuote: "接口：PCIe 4.0 x4，顺序读取 6000MB/s",
      }),
    ]);

    expect(r.rejected).toEqual([]);
    expect(r.accepted).toHaveLength(1);
  });

  it("ASCII 数值按 token 边界匹配：3.0 不能命中 13.0", () => {
    expect(sourceQuoteContainsValue("atxVersion", "3.0", "电源规范：ATX 3.0")).toBe(true);
    expect(sourceQuoteContainsValue("atxVersion", "3.0", "电源规范：ATX 13.0")).toBe(false);
  });

  it("8pin 不能从 18pin 中误命中", () => {
    expect(sourceQuoteContainsValue("powerConnectors", ["8pin"], "供电接口：8 pin")).toBe(
      true,
    );
    expect(sourceQuoteContainsValue("powerConnectors", ["8pin"], "供电接口：18pin")).toBe(
      false,
    );
  });

  it("机箱 radiatorSupport 用 number[] → 接受", () => {
    const caseBuild = makeBuild([
      item("case", null, "Lian Li A3", {
        supportedFormFactors: ["MATX"],
        maxGpuLengthMm: 350,
        maxCoolerHeightMm: 170,
      }),
    ]);
    const r = validateSpecObservations(caseBuild, [
      obs({
        field: "radiatorSupport",
        value: [240, 360],
        sourceQuote: "冷排支持：240 / 360 mm",
      }),
    ]);

    expect(r.rejected).toEqual([]);
    expect(r.accepted).toHaveLength(1);
  });

  it("布尔观测不能把「不支持」当成 true", () => {
    const mbBuild = makeBuild([
      item("motherboard", null, "ASUS B650M", {
        socket: "AM5",
        chipset: "B650",
        formFactor: "MATX",
        memoryType: "DDR5",
        memorySlots: 4,
        m2Slots: 2,
      }),
    ]);
    const asTrue = validateSpecObservations(mbBuild, [
      obs({ field: "hasFrontUsbC", value: true, sourceQuote: "前置 USB-C：不支持" }),
    ]);
    const asFalse = validateSpecObservations(mbBuild, [
      obs({ field: "hasFrontUsbC", value: false, sourceQuote: "前置 USB-C：不支持" }),
    ]);

    expect(asTrue.accepted).toHaveLength(0);
    expect(asTrue.rejected[0]?.reason).toContain("sourceQuote 未包含被观测值");
    expect(asFalse.accepted).toHaveLength(1);
  });
});

describe("T9 · 最高等级取值 + 冲突标记", () => {
  it("S1=336 与 S3=330 并存 → 取 S1 的值，且记录冲突", () => {
    const build = makeBuild([item("gpu", null, "RTX 5080", { chipset: "rtx5080" })]);
    const resolved = resolveParts(build, makeCatalog([]), TS, [
      obs({ authority: "S1-official", value: 336 }),
      obs({
        authority: "S3-aggregator",
        value: 330,
        sourceId: "zol",
        sourceQuote: "尺寸：330 × 145 × 62 mm",
      }),
    ]);
    const part = resolved.byItemIndex[0];
    expect(part?.specs.kind).toBe("gpu");
    expect((part?.specs as unknown as Record<string, unknown>).lengthMm).toBe(336);
    expect(part?.specAuthority?.lengthMm).toBe("S1-official");
    expect(part?.specConflicts).toContain("lengthMm");
  });
});

describe("T10 · 只有 S3 观测 → H 级规则降级 + lowAuthoritySpec 缺口", () => {
  it("psu 只有 S3 的 wattageW → R13 只出 warning，且报告记低权威", () => {
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("motherboard", mb.id, "MB"),
      item("gpu", gpu.id, "GPU"),
      item("psu", null, "电源"),
    ]);
    const catalog = makeCatalog([cpu, mb, gpu]);
    const observations = [
      obs({
        itemIndex: 3,
        field: "wattageW",
        value: 400,
        authority: "S3-aggregator",
        sourceId: "zol",
        sourceUrl: "https://detail.zol.com.cn/psu/x.html",
        sourceQuote: "额定功率：400W",
      }),
    ];
    const resolved = resolveParts(build, catalog, TS, observations);
    const violations = evaluateRules(build, resolved, derivedRules, ctx);
    const v = violations.find((x) => x.ruleId === "psu.wattage-adequate");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("warning"); // 不得出 H 级 error
    expect(v?.basis).toBe("estimated");
    const gaps = collectCoverageGaps(build, resolved, derivedRules);
    expect(gaps.some((g) => g.kind === "lowAuthoritySpec")).toBe(true);
  });
});

describe("T11 · 来源冲突 → 不出 H 级结论 + specConflict 缺口", () => {
  it("S1=850 与 S3=400 冲突 → R13 不执行，报告记 specConflict", () => {
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("motherboard", mb.id, "MB"),
      item("gpu", gpu.id, "GPU"),
      item("psu", null, "电源"),
    ]);
    const catalog = makeCatalog([cpu, mb, gpu]);
    const observations = [
      obs({
        itemIndex: 3,
        field: "wattageW",
        value: 850,
        authority: "S1-official",
        sourceQuote: "额定功率 850W",
      }),
      obs({
        itemIndex: 3,
        field: "wattageW",
        value: 400,
        authority: "S3-aggregator",
        sourceId: "zol",
        sourceUrl: "https://detail.zol.com.cn/psu/x.html",
        sourceQuote: "额定功率：400W",
      }),
    ];
    const resolved = resolveParts(build, catalog, TS, observations);
    const violations = evaluateRules(build, resolved, derivedRules, ctx);
    expect(violations.some((v) => v.ruleId === "psu.wattage-adequate")).toBe(false);
    const gaps = collectCoverageGaps(build, resolved, derivedRules);
    expect(gaps.some((g) => g.kind === "specConflict")).toBe(true);
  });
});
