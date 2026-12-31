/**
 * F2-01：输入归一化与可比性判断。
 *
 * 断言均为精确构成，不使用 `>= n` 松断言。重点验证：
 *  - 外围件包含范围不同 → comparable=false，并写明 blockedBy；
 *  - 价格不完整 → 只影响价格口径，规格仍可比较；
 *  - 缺 Requirement → 中性权重并显式说明；
 *  - 数量/渠道/时间不同 → 逐条写入 adjustments，不静默比较。
 */

import { describe, expect, it } from "vitest";

import type {
  Build,
  BuildItem,
  Catalog,
  Category,
  Part,
  PartSpecs,
  Requirement,
  ReportContext,
} from "../src/model/index.ts";
import { analyzeComparison, compareBuilds } from "../src/report/compare.ts";
import { derivedRules } from "../src/rules/derived/index.ts";

const TS = "2026-10-21T12:00:00+08:00";

function item(category: Category, rawText: string, options: Partial<BuildItem> = {}): BuildItem {
  return {
    category,
    quantity: 1,
    partId: null,
    rawText,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
    ...options,
  };
}

function build(id: string, items: BuildItem[], options: Partial<Build> = {}): Build {
  return {
    id,
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userManual", rawText: null, label: null },
    createdAt: TS,
    ...options,
  };
}

function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    budgetCents: 1000000,
    budgetFlexibility: "hard",
    usageWeights: { gaming: 1 },
    targetResolution: "1440p",
    targetRefreshHz: 165,
    software: [],
    reuseCategories: [],
    upgradeIntent: "oneShot",
    timeWindow: "buyNow",
    constraints: {
      silent: false,
      sizeLimit: "none",
      colorTheme: "any",
      rgbEcosystem: null,
      needWifi: false,
      acceptUsed: false,
      brandAvoid: [],
      region: "CN",
    },
    ...overrides,
  };
}

function ctx(req: Requirement | null = requirement(), catalog?: Catalog): ReportContext {
  return {
    requirement: req,
    platformTable: { version: "none", platforms: {} },
    now: TS,
    catalog: catalog ?? makeCatalog([]),
    rules: derivedRules,
    evidence: [],
    pricing: [],
  };
}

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

function makeCatalog(parts: Part[]): Catalog {
  return {
    version: "test",
    updatedAt: TS,
    parts,
    byId: new Map(parts.map((p) => [p.id, p])),
    byVariantKey: new Map(parts.map((p) => [p.variantKey, p])),
  };
}

function matchedItem(category: Category, part: Part): BuildItem {
  return item(category, `${part.brand} ${part.model}`, {
    partId: part.id,
    matchConfidence: "exact",
  });
}

function pricedItem(category: Category, rawText: string, sourceId: string, observedAt = TS) {
  return item(category, rawText, {
    priceCents: 100000,
    priceRefs: [
      {
        observationId: `obs-${category}-${rawText}`,
        sourceId,
        grade: "E1",
        observedAt,
        sourceKind: "user",
      },
    ],
  });
}

describe("F2-01 包含范围", () => {
  it("A 含显示器、B 不含 → comparable=false，blockedBy 精确说明", () => {
    const a = build("a", [item("cpu", "CPU A"), item("monitor", "显示器 A")]);
    const b = build("b", [item("cpu", "CPU B")]);

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.comparable).toBe(false);
    expect(report.normalization.blockedBy).toEqual([
      "配置包含范围不一致：A 含显示器，B 不含显示器。",
    ]);
    expect(report.recommendation.hasClearWinner).toBe(false);
    expect(report.recommendation.branches).toHaveLength(1);
    expect(report.recommendation.branches[0].choice).toBe("neither");
  });

  it("两边都含显示器 → 不因外围件判为不可比", () => {
    const a = build("a", [item("cpu", "CPU A"), item("monitor", "显示器 A")]);
    const b = build("b", [item("cpu", "CPU B"), item("monitor", "显示器 B")]);

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.comparable).toBe(true);
    expect(report.normalization.blockedBy).toBeNull();
  });
});

describe("F2 规格证据隔离", () => {
  it("A/B 使用各自的 specObservations，不把同字段观察串到另一侧", () => {
    const a = build("a", [item("cpu", "CPU A")]);
    const b = build("b", [item("cpu", "CPU B")]);
    const ctxA = ctx();
    const ctxB = ctx();
    ctxA.specObservations = [
      {
        itemIndex: 0,
        field: "cores",
        value: 8,
        authority: "S1-official",
        sourceId: "amd",
        sourceUrl: "https://www.amd.com/a",
        sourceQuote: "核心数量：8",
        fetchedAt: TS,
      },
    ];
    ctxB.specObservations = [
      {
        itemIndex: 0,
        field: "cores",
        value: 12,
        authority: "S1-official",
        sourceId: "intel",
        sourceUrl: "https://www.intel.com/b",
        sourceQuote: "核心数量：12",
        fetchedAt: TS,
      },
    ];

    const analysis = analyzeComparison(a, b, ctxA, ctxB);
    expect(
      analysis.audits.a.projection.evidence.gaps.some((gap) => gap.kind === "specConflict"),
    ).toBe(false);
    expect(
      analysis.audits.b.projection.evidence.gaps.some((gap) => gap.kind === "specConflict"),
    ).toBe(false);
    expect(analysis.report.diffs.find((diff) => diff.category === "cpu")?.summary).toContain("8");
    expect(analysis.report.diffs.find((diff) => diff.category === "cpu")?.summary).toContain("12");
  });

  it("未知 usage key 不能让 compare 崩溃", () => {
    const invalid = requirement({
      usageWeights: { productivity: 1 } as unknown as Requirement["usageWeights"],
    });
    const a = build("a", [item("gpu", "GPU A")]);
    const b = build("b", [item("gpu", "GPU B")]);

    expect(() => compareBuilds(a, b, ctx(invalid))).not.toThrow();
  });
});

describe("F2-01 价格口径", () => {
  it("一方 totalIsComplete=false → 价格不可比，但规格仍 comparable=true", () => {
    const a = build("a", [pricedItem("cpu", "CPU A", "jd")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });
    const b = build("b", [item("cpu", "CPU B", { priceCents: null })], {
      totalIsComplete: false,
    });

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.comparable).toBe(true);
    expect(report.normalization.blockedBy).toBeNull();
    expect(report.normalization.adjustments).toContain(
      "价格总额不完整（A totalIsComplete=true，B totalIsComplete=false）：价格不可比；规格与兼容性仍可比较。",
    );
  });

  it("价格渠道不同 → 明说价格不可比，规格比较不受影响", () => {
    const a = build("a", [pricedItem("cpu", "CPU A", "jd")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });
    const b = build("b", [pricedItem("cpu", "CPU B", "tmall")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.comparable).toBe(true);
    expect(report.normalization.adjustments).toContain(
      "价格渠道不一致或混用（A：jd；B：tmall）：价格不可比；规格仍可比较。",
    );
  });

  it("价格采集时间不同 → 明说时间口径不一致", () => {
    const a = build("a", [pricedItem("cpu", "CPU A", "jd", "2026-10-20T12:00:00+08:00")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });
    const b = build("b", [pricedItem("cpu", "CPU B", "jd", "2026-10-21T12:00:00+08:00")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.adjustments).toContain(
      "价格采集时间不一致或混用（A：2026-10-20T12:00:00+08:00；B：2026-10-21T12:00:00+08:00）：价格不可比；规格仍可比较。",
    );
  });

  it("同一份配置内混用渠道 → 价格不可比", () => {
    const a = build("a", [pricedItem("cpu", "CPU A", "jd"), pricedItem("gpu", "GPU A", "tmall")], {
      totalIsComplete: true,
      knownTotalCents: 200000,
    });
    const b = build("b", [pricedItem("cpu", "CPU B", "jd"), pricedItem("gpu", "GPU B", "tmall")], {
      totalIsComplete: true,
      knownTotalCents: 200000,
    });

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.adjustments).toContain(
      "价格渠道不一致或混用（A：jd、tmall；B：jd、tmall）：价格不可比；规格仍可比较。",
    );
  });

  it("已知合计与逐项求和不一致 → 显式记账", () => {
    const a = build("a", [pricedItem("cpu", "CPU A", "jd")], {
      totalIsComplete: true,
      knownTotalCents: 99999,
    });
    const b = build("b", [pricedItem("cpu", "CPU B", "jd")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.adjustments).toContain(
      "A 的已知价格合计与原子结算单元求和不一致（合计 99999 分，逐单元 100000 分）：价格不可比，需先统一价格列口径。",
    );
  });

  it("税费/运费口径不同 → 总价不可直接比较", () => {
    const a = build("a", [item("cpu", "CPU A（含税包邮）")]);
    const b = build("b", [item("cpu", "CPU B")]);

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.adjustments).toContain(
      "价格口径不一致：A 提到含税、包邮，B 未提到税费/运费；总价不可直接比较。",
    );
  });

  it("两边都未声明税费/运费 → 说明未知，不假设为不含", () => {
    const a = build("a", [item("cpu", "CPU A")]);
    const b = build("b", [item("cpu", "CPU B")]);

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.adjustments).toContain(
      "两份配置单均未声明税费/运费口径：税费/运费是否包含未知，价格不可直接比较；规格仍可比较。",
    );
  });
});

describe("F2-01 需求与数量口径", () => {
  it("缺 Requirement → 中性权重并显式标注", () => {
    const a = build("a", [item("cpu", "CPU A")]);
    const b = build("b", [item("cpu", "CPU B")]);

    const report = compareBuilds(a, b, ctx(null));
    expect(report.normalization.comparable).toBe(true);
    expect(report.normalization.adjustments).toContain(
      "未提供用途需求或用途权重：按中性权重比较，结论不针对游戏/生产力等特定场景。",
    );
  });

  it("同品类数量不同 → 作为配置差异写入 adjustments，不误判为不可比", () => {
    const a = build("a", [item("memory", "内存 A", { quantity: 2 })]);
    const b = build("b", [item("memory", "内存 B", { quantity: 1 })]);

    const report = compareBuilds(a, b, ctx());
    expect(report.normalization.comparable).toBe(true);
    expect(report.normalization.adjustments).toContain(
      "数量口径不同：内存 A×2 / B×1。这是配置差异，比较时会逐项说明。",
    );
  });
});

describe("F2-01 确定性", () => {
  it("同样输入两次得到逐字节相同的结果", () => {
    const a = build("a", [pricedItem("cpu", "CPU A", "jd")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });
    const b = build("b", [pricedItem("cpu", "CPU B", "jd")], {
      totalIsComplete: true,
      knownTotalCents: 100000,
    });

    const first = JSON.stringify(compareBuilds(a, b, ctx()));
    const second = JSON.stringify(compareBuilds(a, b, ctx()));
    expect(first).toBe(second);
  });

  it("完整分析复用同一轮两侧审计，报告与 compareBuilds 一致", () => {
    const a = build("a", [item("cpu", "CPU A")]);
    const b = build("b", [item("cpu", "CPU B")]);
    const context = ctx();
    const analysis = analyzeComparison(a, b, context);

    expect(JSON.stringify(analysis.report)).toBe(JSON.stringify(compareBuilds(a, b, context)));
    expect(analysis.audits.a.build.id).toBe("a");
    expect(analysis.audits.b.build.id).toBe("b");
  });
});

const gpuA = makePart("part-gpu-a", {
  kind: "gpu",
  chipset: "RTX 5070 Ti",
  vramGb: 16,
  vramType: "GDDR7",
  lengthMm: 320,
  thicknessSlots: 3,
  powerConnectors: ["8pin", "8pin"],
  tdpW: 300,
  peakPowerW: null,
  pcieVersion: 5,
  pcieLanes: 16,
});

const gpuB = makePart("part-gpu-b", {
  ...gpuA.specs,
  vramGb: 12,
  lengthMm: 280,
  tdpW: 220,
} as PartSpecs);

const cpuA = makePart("part-cpu-a", {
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

const cpuB = makePart("part-cpu-b", {
  ...cpuA.specs,
  cores: 16,
  threads: 32,
  tdpW: 170,
} as PartSpecs);

const memA = makePart("part-mem-a", {
  kind: "memory",
  memoryType: "DDR5",
  totalCapacityGb: 32,
  kitCount: 2,
  perStickGb: 16,
  speedMts: 6000,
  casLatency: 30,
  rank: "single",
  voltage: 1.35,
  expoProfile: true,
  xmpProfile: false,
});

const memB = makePart("part-mem-b", {
  ...memA.specs,
  totalCapacityGb: 64,
  perStickGb: 32,
} as PartSpecs);

const storageA = makePart("part-storage-a", {
  kind: "storage",
  interface: "NVMe",
  capacityGb: 1000,
  nand: "TLC",
  hasDram: true,
  tbw: 600,
  formFactor: "M.2 2280",
  pcieVersion: 5,
});

const storageB = makePart("part-storage-b", {
  ...storageA.specs,
  capacityGb: 2000,
  nand: "QLC",
  hasDram: false,
  pcieVersion: 4,
} as PartSpecs);

function twoBuilds(): { a: Build; b: Build; catalog: Catalog } {
  const catalog = makeCatalog([gpuA, gpuB, cpuA, cpuB, memA, memB, storageA, storageB]);
  const a = build("a", [
    matchedItem("gpu", gpuA),
    matchedItem("cpu", cpuA),
    matchedItem("memory", memA),
    matchedItem("storage", storageA),
  ]);
  const b = build("b", [
    matchedItem("gpu", gpuB),
    matchedItem("cpu", cpuB),
    matchedItem("memory", memB),
    matchedItem("storage", storageB),
  ]);
  return { a, b, catalog };
}

describe("F2-02 逐件 Diff", () => {
  it("只输出有差异的品类，相同 SKU 不重复堆参数", () => {
    const catalog = makeCatalog([gpuA, cpuA]);
    const a = build("a", [matchedItem("gpu", gpuA), matchedItem("cpu", cpuA)]);
    const b = build("b", [matchedItem("gpu", gpuA), matchedItem("cpu", cpuA)]);

    const report = compareBuilds(a, b, ctx(requirement(), catalog));
    expect(report.diffs).toEqual([]);
  });

  it("游戏与生产力下同一对配置的 Diff 排序不同", () => {
    const { a, b, catalog } = twoBuilds();
    const gaming = compareBuilds(a, b, ctx(requirement({ usageWeights: { gaming: 1 } }), catalog));
    const productivity = compareBuilds(
      a,
      b,
      ctx(requirement({ usageWeights: { videoEditing: 1 } }), catalog),
    );

    expect(gaming.diffs.map((d) => d.category)).toEqual(["gpu", "cpu", "memory", "storage"]);
    expect(productivity.diffs.map((d) => d.category)).toEqual(["cpu", "memory", "storage", "gpu"]);
    expect(gaming.diffs[0].impactWeight).toBe(100);
    expect(productivity.diffs[0].impactWeight).toBe(90);
  });

  it("两边关键规格都未知 → favors=unknown，不得写成 tie", () => {
    const unknownGpuA = makePart("part-gpu-unknown-a", {
      kind: "gpu",
      chipset: null,
      vramGb: null,
      vramType: null,
      lengthMm: null,
      thicknessSlots: null,
      powerConnectors: null,
      tdpW: null,
      peakPowerW: null,
      pcieVersion: null,
      pcieLanes: null,
    } as unknown as PartSpecs);
    const unknownGpuB = makePart("part-gpu-unknown-b", {
      ...(unknownGpuA.specs as PartSpecs),
    });
    const catalog = makeCatalog([unknownGpuA, unknownGpuB]);
    const a = build("a", [matchedItem("gpu", unknownGpuA)]);
    const b = build("b", [matchedItem("gpu", unknownGpuB)]);

    const report = compareBuilds(a, b, ctx(requirement(), catalog));
    expect(report.diffs).toHaveLength(1);
    expect(report.diffs[0].category).toBe("gpu");
    expect(report.diffs[0].favors).toBe("unknown");
    expect(report.diffs[0].summary).toContain("未核实");
    expect(report.diffs[0].summary).not.toContain("持平");
  });

  it("同类同规格 → favors=tie（确实可判定为持平）", () => {
    const sameSpecsB = makePart("part-gpu-same-specs", {
      ...gpuA.specs,
    } as PartSpecs);
    const catalog = makeCatalog([gpuA, sameSpecsB]);
    const a = build("a", [matchedItem("gpu", gpuA)]);
    const b = build("b", [matchedItem("gpu", sameSpecsB)]);

    const report = compareBuilds(a, b, ctx(requirement(), catalog));
    expect(report.diffs).toHaveLength(1);
    expect(report.diffs[0].favors).toBe("tie");
  });

  it("排序同权重时按固定品类顺序，输出确定", () => {
    const gpuC = makePart("part-gpu-c", { ...gpuB.specs } as PartSpecs);
    const cpuC = makePart("part-cpu-c", { ...cpuB.specs } as PartSpecs);
    const catalog = makeCatalog([gpuA, cpuA, gpuC, cpuC]);
    const a = build("a", [matchedItem("gpu", gpuA), matchedItem("cpu", cpuA)]);
    const b = build("b", [matchedItem("gpu", gpuC), matchedItem("cpu", cpuC)]);
    const report = compareBuilds(
      a,
      b,
      ctx(requirement({ usageWeights: { gaming: 0.5, videoEditing: 0.5 } }), catalog),
    );
    expect(report.diffs.map((d) => d.category)).toEqual(["gpu", "cpu"]);
    expect(JSON.stringify(report)).toBe(
      JSON.stringify(
        compareBuilds(
          a,
          b,
          ctx(requirement({ usageWeights: { gaming: 0.5, videoEditing: 0.5 } }), catalog),
        ),
      ),
    );
  });
});

describe("F2-03 条件化推荐", () => {
  const gpuStrong = makePart("part-gpu-strong", {
    ...gpuA.specs,
    vramGb: 16,
    lengthMm: 280,
    tdpW: 250,
  } as PartSpecs);
  const gpuWeak = makePart("part-gpu-weak", {
    ...gpuA.specs,
    vramGb: 12,
    lengthMm: 320,
    tdpW: 300,
  } as PartSpecs);
  const cpuWeak = makePart("part-cpu-weak", {
    ...cpuA.specs,
    cores: 6,
    threads: 12,
    tdpW: 105,
  } as PartSpecs);
  const cpuStrong = makePart("part-cpu-strong", {
    ...cpuA.specs,
    cores: 16,
    threads: 32,
    tdpW: 120,
  } as PartSpecs);
  const storageTlc = makePart("part-storage-tlc", {
    ...storageA.specs,
    nand: "TLC",
    hasDram: true,
  } as PartSpecs);
  const storageQlc = makePart("part-storage-qlc", {
    ...storageA.specs,
    nand: "QLC",
    hasDram: true,
  } as PartSpecs);

  function splitBuilds(includeStorage = false) {
    const catalog = makeCatalog([gpuStrong, gpuWeak, cpuWeak, cpuStrong, storageTlc, storageQlc]);
    const a = build("a", [
      matchedItem("gpu", gpuStrong),
      matchedItem("cpu", cpuWeak),
      ...(includeStorage ? [matchedItem("storage", storageTlc)] : []),
    ]);
    const b = build("b", [
      matchedItem("gpu", gpuWeak),
      matchedItem("cpu", cpuStrong),
      ...(includeStorage ? [matchedItem("storage", storageQlc)] : []),
    ]);
    return { a, b, catalog };
  }

  it("无未知项时按当前用途权重给出明确赢家", () => {
    const { a, b, catalog } = splitBuilds();
    const gaming = compareBuilds(a, b, ctx(requirement({ usageWeights: { gaming: 1 } }), catalog));
    const video = compareBuilds(
      a,
      b,
      ctx(requirement({ usageWeights: { videoEditing: 1 } }), catalog),
    );

    expect(gaming.recommendation.hasClearWinner).toBe(true);
    expect(gaming.recommendation.branches).toHaveLength(1);
    expect(gaming.recommendation.branches[0].choice).toBe("A");
    expect(gaming.recommendation.branches[0].condition).toBe(
      "按当前需求（游戏 100%）且以已核实规格与审计结论为准",
    );
    expect(video.recommendation.hasClearWinner).toBe(true);
    expect(video.recommendation.branches[0].choice).toBe("B");
    expect(video.recommendation.branches[0].condition).toBe(
      "按当前需求（视频剪辑 100%）且以已核实规格与审计结论为准",
    );
  });

  it("存在未知规格时不得给确定赢家，并给出 A/B/补数据分支", () => {
    const { a, b, catalog } = splitBuilds(true);
    const report = compareBuilds(a, b, ctx(requirement({ usageWeights: { gaming: 1 } }), catalog));

    expect(report.recommendation.hasClearWinner).toBe(false);
    expect(report.recommendation.branches.map((branch) => branch.choice)).toEqual([
      "A",
      "B",
      "neither",
    ]);
    expect(report.recommendation.branches[2].condition).toContain("硬盘");
    expect(report.recommendation.branches[2].reason).toContain("不能按持平处理");
    expect(
      report.recommendation.branches.some((branch) => branch.reason.includes("看你喜好")),
    ).toBe(false);
  });

  it("已核实差异全部持平时 branches 仍非空", () => {
    const catalog = makeCatalog([gpuStrong, cpuWeak]);
    const a = build("a", [matchedItem("gpu", gpuStrong), matchedItem("cpu", cpuWeak)]);
    const b = build("b", [matchedItem("gpu", gpuStrong), matchedItem("cpu", cpuWeak)]);

    const report = compareBuilds(a, b, ctx(requirement(), catalog));

    expect(report.diffs).toEqual([]);
    expect(report.recommendation.hasClearWinner).toBe(false);
    expect(report.recommendation.branches).toEqual([
      {
        condition: "若两套的成交价、售后与质保条件也相同",
        choice: "neither",
        reason: "已核实规格与审计结论没有形成可判定的差异，现有数据无法区分哪套更合适。",
      },
    ]);
  });
});

describe("F2-04 升级路径与连带成本", () => {
  const sourceCpu = makePart("part-cpu-am5", {
    ...cpuA.specs,
    socket: "AM5",
    generation: "Zen4",
  } as PartSpecs);
  const targetCpu = makePart("part-cpu-lga1851", {
    ...cpuA.specs,
    socket: "LGA1851",
    generation: "Arrow Lake",
    cores: 20,
    threads: 28,
  } as PartSpecs);
  const sourceMotherboard = makePart("part-mb-am5", {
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
    biosMinCpuGeneration: "Zen4",
  });
  const targetMotherboard = makePart("part-mb-lga1851", {
    ...(sourceMotherboard.specs as PartSpecs),
    kind: "motherboard",
    socket: "LGA1851",
    chipset: "B860",
    formFactor: "ATX",
    memoryType: "DDR5",
    memorySlots: 4,
    maxMemoryMts: 8000,
    vrmPhases: null,
    m2Slots: 3,
    sataPorts: 4,
    hasFrontUsbC: true,
    biosMinCpuGeneration: "Arrow Lake",
  } as PartSpecs);
  const sourceGpu = makePart("part-gpu-source", {
    ...gpuB.specs,
    chipset: "RTX 5070 Ti",
  } as PartSpecs);
  const targetGpu = makePart("part-gpu-target", {
    ...gpuA.specs,
    chipset: "RTX 5070 Ti",
  } as PartSpecs);
  const sourcePsu = makePart("part-psu-source", {
    kind: "psu",
    wattageW: 650,
    efficiency: "80Plus Gold",
    modular: "full",
    lengthMm: 140,
    connectors: ["8pin", "8pin"],
    atxVersion: "ATX 3.1",
  });
  const targetPsu = makePart("part-psu-target", {
    kind: "psu",
    wattageW: 850,
    efficiency: "80Plus Gold",
    modular: "full",
    lengthMm: 150,
    connectors: ["12V-2x6", "8pin", "8pin"],
    atxVersion: "ATX 3.1",
  });
  const sourceCase = makePart("part-case-source", {
    kind: "case",
    supportedFormFactors: ["ATX", "MATX", "ITX"],
    maxGpuLengthMm: 340,
    maxCoolerHeightMm: 170,
    radiatorSupport: [240, 360],
    fanSlots: 6,
    includedFans: 3,
    frontUsbC: true,
  });
  const targetCase = makePart("part-case-target", {
    ...(sourceCase.specs as PartSpecs),
    kind: "case",
    supportedFormFactors: ["ATX", "MATX"],
    maxGpuLengthMm: 400,
    maxCoolerHeightMm: 180,
    radiatorSupport: [240, 280, 360],
    fanSlots: 8,
    includedFans: 4,
    frontUsbC: true,
  } as PartSpecs);

  function pricedMatchedItem(category: Category, part: Part, priceCents: number): BuildItem {
    return {
      ...matchedItem(category, part),
      priceCents,
      priceRefs: [
        {
          observationId: `obs-${part.id}`,
          sourceId: "jd",
          grade: "E1",
          observedAt: TS,
          sourceKind: "user",
        },
      ],
    };
  }

  function upgradeBuilds() {
    const catalog = makeCatalog([
      sourceCpu,
      targetCpu,
      sourceMotherboard,
      targetMotherboard,
      sourceGpu,
      targetGpu,
      sourcePsu,
      targetPsu,
      sourceCase,
      targetCase,
    ]);
    const a = build(
      "a",
      [
        pricedMatchedItem("cpu", sourceCpu, 100000),
        pricedMatchedItem("motherboard", sourceMotherboard, 80000),
        pricedMatchedItem("gpu", sourceGpu, 150000),
        pricedMatchedItem("psu", sourcePsu, 50000),
        pricedMatchedItem("case", sourceCase, 20000),
      ],
      { knownTotalCents: 400000, totalIsComplete: true },
    );
    const b = build(
      "b",
      [
        pricedMatchedItem("cpu", targetCpu, 200000),
        pricedMatchedItem("motherboard", targetMotherboard, 120000),
        pricedMatchedItem("gpu", targetGpu, 490000),
        pricedMatchedItem("psu", targetPsu, 70000),
        pricedMatchedItem("case", targetCase, 30000),
      ],
      { knownTotalCents: 910000, totalIsComplete: true },
    );
    return { a, b, catalog };
  }

  it("CPU→主板/BIOS、GPU→电源/机箱，直接差价精确且不编连带费用", () => {
    const { a, b, catalog } = upgradeBuilds();
    const report = compareBuilds(a, b, ctx(requirement(), catalog));
    const cpuPath = report.upgradePath.find((path) => path.from.startsWith("A CPU："));
    const gpuPath = report.upgradePath.find((path) => path.from.startsWith("A 显卡："));

    expect(cpuPath?.costDeltaCents).toBe(100000);
    expect(cpuPath?.dependentChanges).toHaveLength(2);
    expect(cpuPath?.dependentChanges[0]).toContain("必须同步更换主板");
    expect(cpuPath?.dependentChanges[1]).toMatch(/^BIOS：/);
    expect(cpuPath?.note).toContain("连带更换、线材与人工费用未计入");

    expect(gpuPath?.costDeltaCents).toBe(340000);
    expect(gpuPath?.dependentChanges).toHaveLength(2);
    expect(gpuPath?.dependentChanges[0]).toMatch(/^电源：/);
    expect(gpuPath?.dependentChanges[1]).toMatch(/^机箱：/);
  });

  it("任一侧价格缺失时 costDeltaCents=null，并明确差价未计算", () => {
    const { a, b, catalog } = upgradeBuilds();
    const bMissingGpuPrice = {
      ...b,
      items: b.items.map((buildItem) =>
        buildItem.category === "gpu"
          ? { ...buildItem, priceCents: null, priceRefs: [] }
          : buildItem,
      ),
      knownTotalCents: b.knownTotalCents - 490000,
      totalIsComplete: false,
    };

    const report = compareBuilds(a, bMissingGpuPrice, ctx(requirement(), catalog));
    const gpuPath = report.upgradePath.find((path) => path.from.startsWith("A 显卡："));

    expect(gpuPath?.costDeltaCents).toBeNull();
    expect(gpuPath?.note).toContain("直接差价未计算");
    expect(gpuPath?.note).toContain("也未计入");
  });

  it("数量不是单件时不做不可靠的单价差计算", () => {
    const { a, b, catalog } = upgradeBuilds();
    const bQuantityTwo = {
      ...b,
      items: b.items.map((buildItem) =>
        buildItem.category === "gpu" ? { ...buildItem, quantity: 2 } : buildItem,
      ),
    };

    const report = compareBuilds(a, bQuantityTwo, ctx(requirement(), catalog));
    const gpuPath = report.upgradePath.find((path) => path.from.startsWith("A 显卡："));

    expect(gpuPath?.costDeltaCents).toBeNull();
    expect(gpuPath?.note).toContain("数量不是可直接相减的单件");
  });
});
