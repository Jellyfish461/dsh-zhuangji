/**
 * 契约 v1.7：`BuildItem.declared` + 瞬时 Part + 区间判定。
 *
 * 这三条测试对应 `docs/PROJECT.md` §6 的声明/降级语义：
 *  ① 用户写明的规格（如 850W）能在**没有 partId** 时参与判定；
 *  ② 依赖声明值的结论标 `basis: "estimated"`，并产出「来源未核实」缺口；
 *  ③ 只有芯片档位、没有确切型号时，用档位区间给出**风险级**结论（不是 H 级）。
 */

import { describe, expect, it } from "vitest";

import type { Build, BuildItem, Catalog, Part, PartSpecs } from "../src/model/index.ts";
import { resolveParts } from "../src/catalog/index.ts";
import { collectCoverageGaps } from "../src/report/gaps.ts";
import { buildMustClarify } from "../src/report/clarify.ts";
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

const cpu = makePart("c-cpu", {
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

const mb = makePart("c-mb", {
  kind: "motherboard",
  socket: "AM5",
  chipset: "B650",
  formFactor: "ATX",
  memoryType: "DDR5",
  memorySlots: 4,
  maxMemoryMts: 5600,
  vrmPhases: null,
  m2Slots: 2,
  sataPorts: 4,
  hasFrontUsbC: true,
  biosMinCpuGeneration: null,
});

const gpu = makePart("c-gpu", {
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

const casePart = makePart("c-case", {
  kind: "case",
  supportedFormFactors: ["ATX", "MATX"],
  maxGpuLengthMm: 320,
  maxCoolerHeightMm: 160,
  radiatorSupport: [240, 360],
  fanSlots: 6,
  includedFans: 3,
  frontUsbC: true,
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
    id: "declared-specs-test",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userManual", rawText: null, label: null },
    createdAt: TS,
  };
}

const ctx = {
  requirement: null,
  platformTable: { version: "none", platforms: {} },
  now: TS,
};

describe("契约 v1.7 · declared 规格参与判定", () => {
  it("未匹配的电源但有 declared.wattageW → 生成瞬时 Part（id 前缀 declared:）", () => {
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("psu", null, "金牌 400W", { wattageW: 400 }),
    ]);
    const resolved = resolveParts(build, makeCatalog([cpu]), TS);
    const part = resolved.byItemIndex[1];
    expect(part).not.toBeNull();
    expect(part?.id).toBe("declared:1");
    expect(part?.specs.kind).toBe("psu");
    expect((part?.specs as unknown as Record<string, unknown>).wattageW).toBe(400);
    // 用户声明值不是官方数据 → 字段级权威标 unknown
    expect(part?.specAuthority?.wattageW).toBe("unknown");
  });

  it("电源瓦数不足 → 命中 R13，且 basis=estimated（结论依赖用户声明值）", () => {
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("motherboard", mb.id, "MB"),
      item("gpu", gpu.id, "GPU"),
      item("psu", null, "金牌 400W", { wattageW: 400 }),
    ]);
    const catalog = makeCatalog([cpu, mb, gpu]);
    const violations = evaluateRules(build, resolveParts(build, catalog, TS), derivedRules, ctx);
    const v = violations.find((x) => x.ruleId === "psu.wattage-adequate");
    expect(v).toBeDefined();
    expect(v?.basis).toBe("estimated");
    // (120 + 200) × 1.3 = 416W > 400W
    expect(v?.message).toContain("416");
  });

  it("声明值缺字段记为「用户未提供」，不冒充型号库缺口", () => {
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("motherboard", mb.id, "MB"),
      item("gpu", gpu.id, "GPU"),
      item("case", casePart.id, "CASE"),
      item("psu", null, "金牌 400W", { wattageW: 400 }),
    ]);
    const catalog = makeCatalog([cpu, mb, gpu, casePart]);
    const resolved = resolveParts(build, catalog, TS);
    const gaps = collectCoverageGaps(build, resolved, derivedRules);
    // psu.connectors 没提供：必须进 specMissing，但措辞是「用户未提供」，不是「型号库中缺失」
    const connectorGap = gaps.find(
      (g) => g.kind === "specMissing" && g.description.includes("psu.connectors"),
    );
    expect(connectorGap?.description).toContain("用户未提供");
    expect(connectorGap?.description).not.toContain("在型号库中缺失");
    // 声明值仍然走低权威记账
    expect(gaps.some((g) => g.kind === "lowAuthoritySpec")).toBe(true);
  });

  it("追问话术先承认已读到的参数，再问缺的那一项（不把「850W」说成「只写金牌750W」）", () => {
    const build = makeBuild([item("psu", null, "海韵FOCUS GX-850", { wattageW: 850 })]);
    const items = buildMustClarify(build, resolveParts(build, makeCatalog([]), TS));
    expect(items).toHaveLength(1);
    expect(items[0].askSeller).toContain("已从原文读到：850W");
    expect(items[0].askSeller).toContain("还需要");
  });
});

describe("契约 v1.7 · 档位区间判定（只有芯片、没有确切型号）", () => {
  it("机器限长 320mm + 只写 RTX 5080 → 出风险（basis=estimated），不出 H 级结论", () => {
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("motherboard", mb.id, "MB"),
      item("case", casePart.id, "CASE"),
      item("gpu", null, "RTX 5080", { chipset: "rtx5080", vramGb: 16 }),
    ]);
    const catalog = makeCatalog([cpu, mb, casePart]);
    const violations = evaluateRules(build, resolveParts(build, catalog, TS), derivedRules, ctx);
    const range = violations.find((v) => v.ruleId === "gpu.case.length-range");
    expect(range).toBeDefined();
    expect(range?.basis).toBe("estimated");
    expect(range?.severity).toBe("warning");
    expect(range?.message).toContain("5080");
    // 精确规则不得越俎代庖
    expect(violations.some((v) => v.ruleId === "gpu.case.length")).toBe(false);
  });

  it("机箱限长 400mm → 区间规则不报（最长也放得下）", () => {
    const bigCase = makePart("c-big", {
      ...casePart.specs,
      kind: "case",
      maxGpuLengthMm: 400,
    } as PartSpecs);
    const build = makeBuild([
      item("cpu", cpu.id, "CPU"),
      item("motherboard", mb.id, "MB"),
      item("case", bigCase.id, "BIG"),
      item("gpu", null, "RTX 5080", { chipset: "rtx5080" }),
    ]);
    const catalog = makeCatalog([cpu, mb, bigCase]);
    const violations = evaluateRules(build, resolveParts(build, catalog, TS), derivedRules, ctx);
    expect(violations.some((v) => v.ruleId === "gpu.case.length-range")).toBe(false);
  });
});
