/**
 * 规则引擎与派生规则的单元测试（20 号文档 §7 T1–T7 之外的规则行为验证）。
 * 用内联构造的 Part/Catalog 直接驱动，不依赖 fixture 文件。
 */

import { describe, expect, it } from "vitest";

import type {
  Build,
  BuildItem,
  Catalog,
  DerivedRule,
  Part,
  PartSpecs,
  ReportContext,
  Rule,
} from "../src/model/index.ts";
import { evaluateRules, pick, renderTemplate } from "../src/rules/engine.ts";
import { derivedRules } from "../src/rules/derived/index.ts";
import { resolveParts } from "../src/catalog/index.ts";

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
    sources: [
      { sourceId: "user-input", url: null, fetchedAt: TS, grade: "E1", authority: "unknown" },
    ],
    updatedAt: TS,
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

function item(category: BuildItem["category"], partId: string | null, rawText: string): BuildItem {
  return {
    category,
    quantity: 1,
    partId,
    rawText,
    matchConfidence: partId === null ? "none" : "exact",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
  };
}

function makeBuild(items: BuildItem[]): Build {
  return {
    id: "build-test",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userManual", rawText: null, label: null },
    createdAt: TS,
  };
}

function makeCtx(catalog: Catalog, rules: Rule[]): ReportContext {
  return {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: TS,
    catalog,
    rules,
    evidence: [],
    pricing: [],
  };
}

function run(build: Build, catalog: Catalog) {
  return evaluateRules(
    build,
    resolveParts(build, catalog),
    derivedRules,
    makeCtx(catalog, derivedRules),
  );
}

// —— 公共测试件 —— //

const cpu265k = makePart("t-cpu-265k", {
  kind: "cpu",
  socket: "LGA1851",
  cores: 20,
  threads: 20,
  baseClockGhz: 3.9,
  boostClockGhz: 5.5,
  tdpW: 125,
  pl2W: 250,
  hasIgpu: true,
  memoryTypes: ["DDR5"],
  maxMemoryMts: 6400,
  pcieVersion: 5,
  pcieLanes: 24,
  generation: "Arrow Lake",
});

const cpuNoIgpu = makePart("t-cpu-noigpu", {
  ...cpu265k.specs,
  hasIgpu: false,
} as PartSpecs);

const gpu4090 = makePart("t-gpu-4090", {
  kind: "gpu",
  chipset: "RTX 4090",
  vramGb: 24,
  vramType: "GDDR6X",
  lengthMm: 357.6,
  thicknessSlots: 3.5,
  powerConnectors: ["12VHPWR"],
  tdpW: 450,
  peakPowerW: 600,
  pcieVersion: 4,
  pcieLanes: 16,
});

const gpuTwo8pin = makePart("t-gpu-2x8pin", {
  ...gpu4090.specs,
  powerConnectors: ["8pin", "8pin"],
} as PartSpecs);

const gpuOddConnector = makePart("t-gpu-odd", {
  ...gpu4090.specs,
  powerConnectors: ["神秘接口"],
} as PartSpecs);

const psu500 = makePart("t-psu-500", {
  kind: "psu",
  wattageW: 500,
  efficiency: null,
  modular: "none",
  lengthMm: null,
  connectors: ["8pin"],
  atxVersion: null,
});

const psu1000 = makePart("t-psu-1000", {
  ...psu500.specs,
  wattageW: 1000,
} as PartSpecs);

const memSingle32 = makePart("t-mem-single-32", {
  kind: "memory",
  memoryType: "DDR4",
  totalCapacityGb: 32,
  kitCount: 1,
  perStickGb: 32,
  speedMts: 3200,
  casLatency: 16,
  rank: "single",
  voltage: 1.35,
  expoProfile: false,
  xmpProfile: true,
});

const memKit48 = makePart("t-mem-kit-48", {
  ...memSingle32.specs,
  memoryType: "DDR5",
  totalCapacityGb: 48,
  kitCount: 2,
  perStickGb: 24,
  speedMts: 8200,
} as PartSpecs);

describe("engine 基础行为", () => {
  it("T-0.1：恒返回 null 的 R8（gpu.case.slots）已从规则库移除", () => {
    expect(derivedRules.map((r) => r.id)).not.toContain("gpu.case.slots");
  });

  it("pick：null/undefined → null，值原样返回", () => {
    expect(pick(null)).toBeNull();
    expect(pick(undefined)).toBeNull();
    expect(pick(5)).toBe(5);
    expect(pick("AM5")).toBe("AM5");
  });

  it("renderTemplate：替换 {var}，未知占位符保留", () => {
    expect(renderTemplate("a={a} b={b}", { a: 1, b: "x" })).toBe("a=1 b=x");
    expect(renderTemplate("保持 {unknown} 原样", { a: 1 })).toBe("保持 {unknown} 原样");
    expect(renderTemplate("无变量", undefined)).toBe("无变量");
  });

  it("规则抛异常不崩溃，转为 info 条目", () => {
    const boom: DerivedRule = {
      id: "test.boom",
      category: "H",
      severity: "error",
      kind: "derived",
      requires: [],
      evaluate: () => {
        throw new Error("boom");
      },
      message: "m",
      advice: "a",
      updatedAt: TS,
    };
    const catalog = makeCatalog([]);
    const out = evaluateRules(
      makeBuild([]),
      { byItemIndex: [], byCategory: {} },
      [boom],
      makeCtx(catalog, [boom]),
    );
    expect(out).toHaveLength(1);
    expect(out[0].severity).toBe("info");
    expect(out[0].message).toContain("执行失败");
    expect(out[0].message).toContain("test.boom");
  });

  it("输出按 severity 排序：error 在 warning 之前", () => {
    const warn: DerivedRule = {
      id: "test.warn",
      category: "S",
      severity: "warning",
      kind: "derived",
      requires: [],
      evaluate: () => ({ subjectItemIndexes: [] }),
      message: "w",
      advice: "w",
      updatedAt: TS,
    };
    const err: DerivedRule = {
      id: "test.err",
      category: "H",
      severity: "error",
      kind: "derived",
      requires: [],
      evaluate: () => ({ subjectItemIndexes: [] }),
      message: "e",
      advice: "e",
      updatedAt: TS,
    };
    const catalog = makeCatalog([]);
    const out = evaluateRules(
      makeBuild([]),
      { byItemIndex: [], byCategory: {} },
      [warn, err],
      makeCtx(catalog, []),
    );
    expect(out.map((v) => v.severity)).toEqual(["error", "warning"]);
  });
});

describe("R13 psu.wattage-adequate", () => {
  it("500W 带不动 125W+450W：ceil((125+450)×1.3)=748W → 报错", () => {
    const catalog = makeCatalog([cpu265k, gpu4090, psu500]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-4090", "gpu"),
        item("psu", "t-psu-500", "psu"),
      ]),
      catalog,
    );
    const v = out.find((x) => x.ruleId === "psu.wattage-adequate");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("error");
    expect(v?.message).toContain("748");
    expect(v?.advice).toContain("1.3");
  });

  it("1000W 足够 → 不报", () => {
    const catalog = makeCatalog([cpu265k, gpu4090, psu1000]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-4090", "gpu"),
        item("psu", "t-psu-1000", "psu"),
      ]),
      catalog,
    );
    expect(out.find((x) => x.ruleId === "psu.wattage-adequate")).toBeUndefined();
  });
});

describe("R14 psu.connector-match（PCIe 供电口语义）", () => {
  it("电源 1 个 8pin < 显卡需要 2 个 → 报错", () => {
    const catalog = makeCatalog([cpu265k, gpuTwo8pin, psu500]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-2x8pin", "gpu"),
        item("psu", "t-psu-500", "psu"),
      ]),
      catalog,
    );
    const v = out.find((x) => x.ruleId === "psu.connector-match");
    expect(v).toBeDefined();
    expect(v?.message).toContain("1 个");
    expect(v?.message).toContain("2 个");
  });

  it("电源 1 个 8pin 不能覆盖 1 个 12VHPWR（转接至少需要 2 个 8pin）→ 报错", () => {
    const catalog = makeCatalog([cpu265k, gpu4090, psu500]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-4090", "gpu"),
        item("psu", "t-psu-500", "psu"),
      ]),
      catalog,
    );
    const v = out.find((x) => x.ruleId === "psu.connector-match");
    expect(v).toBeDefined();
    expect(v?.message).toContain("12VHPWR");
  });

  it("电源 2 个 8pin 可供 12VHPWR 转接 → 不报", () => {
    const psu2x8 = makePart("t-psu-2x8", {
      ...psu500.specs,
      connectors: ["8pin", "8pin"],
    } as PartSpecs);
    const catalog = makeCatalog([cpu265k, gpu4090, psu2x8]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-4090", "gpu"),
        item("psu", "t-psu-2x8", "psu"),
      ]),
      catalog,
    );
    expect(out.find((x) => x.ruleId === "psu.connector-match")).toBeUndefined();
  });

  it("主板 20+4pin 与 CPU 4+4pin 不参与显卡 PCIe 计数", () => {
    const gpu1x8 = makePart("t-gpu-1x8", {
      ...gpu4090.specs,
      powerConnectors: ["8pin"],
    } as PartSpecs);
    const psu = makePart("t-psu-eps", {
      ...psu500.specs,
      connectors: ["8pin", "20+4pin", "4+4pin", "SATA"],
    } as PartSpecs);
    const catalog = makeCatalog([cpu265k, gpu1x8, psu]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-1x8", "gpu"),
        item("psu", "t-psu-eps", "psu"),
      ]),
      catalog,
    );
    expect(out.find((x) => x.ruleId === "psu.connector-match")).toBeUndefined();
  });

  it("出现无法识别的接口字符串 → 返回 null（不猜）", () => {
    const catalog = makeCatalog([cpu265k, gpuOddConnector, psu500]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-odd", "gpu"),
        item("psu", "t-psu-500", "psu"),
      ]),
      catalog,
    );
    expect(out.find((x) => x.ruleId === "psu.connector-match")).toBeUndefined();
  });

  it("「8pin x4」按 4 个插头计数", () => {
    const psu8x4 = makePart("t-psu-8x4", {
      ...psu500.specs,
      wattageW: 1000,
      connectors: ["8pin x4"],
    } as PartSpecs);
    const catalog = makeCatalog([cpu265k, gpuTwo8pin, psu8x4]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-2x8pin", "gpu"),
        item("psu", "t-psu-8x4", "psu"),
      ]),
      catalog,
    );
    expect(out.find((x) => x.ruleId === "psu.connector-match")).toBeUndefined();
  });

  it("电源接口清单为空 → H 级不判通过，S 级数据质量明确提示", () => {
    const psuEmpty = makePart("t-psu-empty", {
      ...psu500.specs,
      wattageW: 1000,
      connectors: [],
    } as PartSpecs);
    const catalog = makeCatalog([cpu265k, gpuTwo8pin, psuEmpty]);
    const out = run(
      makeBuild([
        item("cpu", "t-cpu-265k", "cpu"),
        item("gpu", "t-gpu-2x8pin", "gpu"),
        item("psu", "t-psu-empty", "psu"),
      ]),
      catalog,
    );

    expect(out.find((x) => x.ruleId === "psu.connector-match")).toBeUndefined();
    const quality = out.find((x) => x.ruleId === "psu.connector-data-quality");
    expect(quality?.severity).toBe("warning");
    expect(quality?.message).toContain("空清单");
  });
});

describe("R16 gpu.required-no-igpu", () => {
  it("无核显 CPU 且配置单无独显 → 报错", () => {
    const catalog = makeCatalog([cpuNoIgpu]);
    const out = run(
      makeBuild([item("cpu", "t-cpu-noigpu", "cpu"), item("psu", "t-psu-500", "psu")]),
      catalog,
    );
    const v = out.find((x) => x.ruleId === "gpu.required-no-igpu");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("error");
    expect(v?.message).toContain("没有核显");
  });

  it("加了独显 → 不报", () => {
    const catalog = makeCatalog([cpuNoIgpu, gpu4090]);
    const out = run(
      makeBuild([item("cpu", "t-cpu-noigpu", "cpu"), item("gpu", "t-gpu-4090", "gpu")]),
      catalog,
    );
    expect(out.find((x) => x.ruleId === "gpu.required-no-igpu")).toBeUndefined();
  });
});

describe("内存规则 R5/R6", () => {
  it("单条 32GB → 单通道 warning", () => {
    const catalog = makeCatalog([memSingle32]);
    const out = run(makeBuild([item("memory", "t-mem-single-32", "mem")]), catalog);
    const v = out.find((x) => x.ruleId === "mem.single-channel-warning");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("warning");
    expect(v?.message).toContain("单通道");
  });

  it("2×24GB 套装 → 不报单通道", () => {
    const catalog = makeCatalog([memKit48]);
    const out = run(makeBuild([item("memory", "t-mem-kit-48", "mem")]), catalog);
    expect(out.find((x) => x.ruleId === "mem.single-channel-warning")).toBeUndefined();
  });

  it("两条不同型号内存 → 混插 warning", () => {
    const catalog = makeCatalog([memSingle32, memKit48]);
    const out = run(
      makeBuild([
        item("memory", "t-mem-single-32", "memA"),
        item("memory", "t-mem-kit-48", "memB"),
      ]),
      catalog,
    );
    const v = out.find((x) => x.ruleId === "mem.kit-mismatch");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("warning");
    expect(v?.subjectItemIndexes).toEqual([0, 1]);
  });
});
