import { describe, expect, it } from "vitest";

import type { Requirement } from "../src/model/index.ts";
import {
  selectAnchorCombinations,
  type GenerationCandidateInput,
} from "../src/generate/anchors.ts";
import {
  BUILD_BEAM_WIDTH,
  composeBuildCandidates,
  type ComponentCandidateInput,
} from "../src/generate/components.ts";
import { convergeBuildBudget } from "../src/generate/convergence.ts";
import { generateBuildOptions } from "../src/generate/pipeline.ts";

const TS = "2026-10-21T12:00:00+08:00";

function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    budgetCents: 800000,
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

function offer(name: string, priceCents: number) {
  return {
    sourceId: "official-shop",
    sourceUrl: "https://item.jd.com/100012043978.html",
    sourceQuote: `${name} 当前售价 ¥${priceCents / 100}`,
    authority: "S2-curated" as const,
    priceGrade: "E2" as const,
    platform: "jd" as const,
    observedAt: TS,
  };
}

const cpu: GenerationCandidateInput = {
  category: "cpu",
  brand: "AMD",
  model: "Ryzen 7 9700X",
  rawText: "AMD Ryzen 7 9700X",
  priceCents: 150000,
  declared: {
    socket: "AM5",
    cores: 8,
    threads: 16,
    tdpW: 120,
    hasIgpu: true,
    memoryTypes: ["DDR5"],
    generation: "Zen5",
  },
  offer: offer("cpu", 150000),
};

const gpu: GenerationCandidateInput = {
  category: "gpu",
  brand: "NVIDIA",
  model: "RTX 5070",
  rawText: "RTX 5070",
  priceCents: 320000,
  declared: {
    chipset: "RTX 5070",
    vramGb: 12,
    lengthMm: 300,
    thicknessSlots: 2,
    powerConnectors: ["8pin", "8pin"],
    tdpW: 250,
  },
  offer: offer("gpu", 320000),
};

function motherboard(overrides: Record<string, unknown> = {}): ComponentCandidateInput {
  return {
    category: "motherboard",
    brand: "ASUS",
    model: "B650M",
    rawText: "B650M 主板",
    priceCents: 70000,
    declared: {
      socket: "AM5",
      chipset: "B650",
      formFactor: "MATX",
      memoryType: "DDR5",
      memorySlots: 4,
      m2Slots: 2,
      hasFrontUsbC: true,
    },
    offer: offer("motherboard", 70000),
    ...overrides,
  };
}

function memory(overrides: Record<string, unknown> = {}): ComponentCandidateInput {
  return {
    category: "memory",
    brand: "Kingston",
    model: "FURY DDR5 32GB",
    rawText: "DDR5 6000 32GB（2×16GB）",
    priceCents: 60000,
    declared: {
      memoryType: "DDR5",
      totalCapacityGb: 32,
      kitCount: 2,
      perStickGb: 16,
      speedMts: 6000,
      casLatency: 30,
    },
    offer: offer("memory", 60000),
    ...overrides,
  };
}

function storage(overrides: Record<string, unknown> = {}): ComponentCandidateInput {
  return {
    category: "storage",
    brand: "Kingston",
    model: "NV3 1TB",
    rawText: "NVMe 1TB TLC",
    priceCents: 50000,
    declared: {
      interface: "NVMe",
      capacityGb: 1000,
      pcieVersion: 4,
    },
    offer: offer("storage", 50000),
    ...overrides,
  };
}

function psu(overrides: Record<string, unknown> = {}): ComponentCandidateInput {
  return {
    category: "psu",
    brand: "Seasonic",
    model: "FOCUS GX-750",
    rawText: "750W 金牌全模组",
    priceCents: 60000,
    declared: {
      wattageW: 750,
      efficiency: "80Plus Gold",
      modular: "full",
      lengthMm: 150,
      connectors: ["8pin", "8pin", "8pin"],
    },
    offer: offer("psu", 60000),
    ...overrides,
  };
}

function cooler(overrides: Record<string, unknown> = {}): ComponentCandidateInput {
  return {
    category: "cooler",
    brand: "DeepCool",
    model: "AK620",
    rawText: "六热管风冷",
    priceCents: 35000,
    declared: {
      type: "air",
      tdpRatingW: 220,
      heightMm: 150,
      radiatorSizeMm: null,
      supportedSockets: ["AM5"],
    },
    offer: offer("cooler", 35000),
    ...overrides,
  };
}

function pcCase(overrides: Record<string, unknown> = {}): ComponentCandidateInput {
  return {
    category: "case",
    brand: "Lian Li",
    model: "A3",
    rawText: "MATX 中塔机箱",
    priceCents: 25000,
    declared: {
      supportedFormFactors: ["ATX", "MATX", "ITX"],
      maxGpuLengthMm: 350,
      maxCoolerHeightMm: 170,
      radiatorSupport: [240, 360],
      includedFans: 3,
    },
    offer: offer("case", 25000),
    ...overrides,
  };
}

function anchorSelection() {
  return selectAnchorCombinations(requirement(), [cpu, gpu], TS);
}

describe("F1-07 其余件组合与 H 级硬剪", () => {
  it("兼容候选生成完整 Build，价格完整后交给 F3 审计", () => {
    const result = composeBuildCandidates(requirement(), anchorSelection(), [
      motherboard(),
      memory(),
      storage(),
      psu(),
      cooler(),
      pcCase(),
    ]);

    expect(result.candidates).toHaveLength(1);
    expect(result.rejectedCompositions).toEqual([]);
    const candidate = result.candidates[0];
    expect(candidate.build.items.map((item) => item.category)).toEqual([
      "cpu",
      "gpu",
      "motherboard",
      "memory",
      "storage",
      "psu",
      "cooler",
      "case",
    ]);
    expect(candidate.build.items.map((item) => item.partId)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(candidate.build.items.find((item) => item.category === "motherboard")?.rawText).toBe(
      "ASUS B650M 主板",
    );
    expect(candidate.build.knownTotalCents).toBe(770000);
    expect(candidate.build.totalIsComplete).toBe(true);
    expect(candidate.build.budgetStatus).toBe("feasible");
    expect(candidate.audit.build.id).toBe("generated-f1-1");
    expect(candidate.build.items[0].priceRefs[0].grade).toBe("E2");
  });

  it("CPU 插槽不匹配直接剪掉", () => {
    const wrongBoard = motherboard({
      declared: {
        ...(motherboard().declared as Record<string, unknown>),
        socket: "LGA1851",
      },
    });
    const result = composeBuildCandidates(requirement(), anchorSelection(), [
      wrongBoard,
      memory(),
      storage(),
      psu(),
      cooler(),
      pcCase(),
    ]);

    expect(result.candidates).toEqual([]);
    expect(
      result.rejectedCandidates.map(({ candidate, reason }) => ({
        rawText: candidate.rawText,
        reason,
      })),
    ).toEqual([
      {
        rawText: "B650M 主板",
        reason: "主板插槽 LGA1851 与 CPU AM5 不一致",
      },
    ]);
  });

  it("电源功率或接口不足直接剪掉", () => {
    const weakPsu = psu({
      declared: {
        ...(psu().declared as Record<string, unknown>),
        wattageW: 400,
        connectors: ["8pin"],
      },
    });
    const result = composeBuildCandidates(requirement(), anchorSelection(), [
      motherboard(),
      memory(),
      storage(),
      weakPsu,
      cooler(),
      pcCase(),
    ]);

    expect(result.candidates).toEqual([]);
    expect(
      result.rejectedCandidates.map(({ candidate, reason }) => ({
        rawText: candidate.rawText,
        reason,
      })),
    ).toEqual([
      { rawText: "750W 金牌全模组", reason: "电源额定功率低于估算需求 481W" },
      {
        rawText: "750W 金牌全模组",
        reason: "电源 PCIe 8pin 供电口不足：需要 2 个，电源只有 1 个",
      },
    ]);
  });

  it("缺关键规格的其余件带原因拒绝", () => {
    const missingSlots = motherboard({
      declared: {
        socket: "AM5",
        chipset: "B650",
        formFactor: "MATX",
        memoryType: "DDR5",
      },
    });
    const result = composeBuildCandidates(requirement(), anchorSelection(), [
      missingSlots,
      memory(),
      storage(),
      psu(),
      cooler(),
      pcCase(),
    ]);

    expect(result.candidates).toEqual([]);
    expect(result.rejectedCandidates[0].reason).toBe(
      "declared.memorySlots 必须是数字（不要带单位）",
    );
  });

  it("缺品类时明确列出，不能把部分配置当完整方案", () => {
    const result = composeBuildCandidates(requirement(), anchorSelection(), [motherboard()]);

    expect(result.candidates).toEqual([]);
    expect(result.missingCategories).toEqual(["memory", "storage", "psu", "cooler", "case"]);
  });

  it("每个品类展开后按 beam 宽度 200 确定性截断", () => {
    const variants = <T extends ComponentCandidateInput>(
      base: T,
      prices: number[],
    ): ComponentCandidateInput[] =>
      prices.map((priceCents, index) => ({
        ...base,
        rawText: `${base.rawText}-${index}`,
        priceCents,
        offer: offer(`${base.category}-${index}`, priceCents),
      }));
    const inputs = [
      ...variants(motherboard(), [69000, 70000, 71000, 72000]),
      ...variants(memory(), [59000, 60000, 61000, 62000]),
      ...variants(storage(), [49000, 50000, 51000, 52000]),
      ...variants(psu(), [59000, 60000, 61000, 62000]),
      ...variants(cooler(), [34000, 35000, 36000, 37000]),
      ...variants(pcCase(), [24000, 25000, 26000, 27000]),
    ];

    const result = composeBuildCandidates(requirement(), anchorSelection(), inputs);

    expect(BUILD_BEAM_WIDTH).toBe(200);
    expect(result.beamWidth).toBe(200);
    expect(result.truncated).toBe(true);
    expect(result.triedCompositions).toBe(200);
    expect(result.candidates).toHaveLength(200);
    expect(result.notes).toContain("候选状态超过 beam 宽度 200，已确定性截断。");
  });

  it("同样输入两次输出逐字节一致", () => {
    const inputs = [motherboard(), memory(), storage(), psu(), cooler(), pcCase()];
    const anchors = anchorSelection();

    expect(JSON.stringify(composeBuildCandidates(requirement(), anchors, inputs))).toBe(
      JSON.stringify(composeBuildCandidates(requirement(), anchors, inputs)),
    );
  });
});

describe("F1-09 预算收敛", () => {
  function composition(budgetCents = 800000) {
    const req = requirement({ budgetCents });
    const anchors = selectAnchorCombinations(req, [cpu, gpu], TS);
    return {
      anchors,
      composition: composeBuildCandidates(req, anchors, [
        motherboard(),
        memory(),
        storage(),
        psu(),
        cooler(),
        pcCase(),
      ]),
    };
  }

  it("落在 85%–100% 目标区间时返回 feasible", () => {
    const { anchors, composition: builds } = composition();
    const result = convergeBuildBudget(anchors, builds);

    expect(result.status).toBe("feasible");
    expect(result.planningBudgetCents).toBe(800000);
    expect(result.targetMinCents).toBe(680000);
    expect(result.targetMaxCents).toBe(800000);
    expect(result.options.map((option) => option.totalPriceCents)).toEqual([770000]);
    expect(result.minimumObservedPriceCents).toBe(770000);
    expect(result.minimumFeasiblePriceCents).toBe(770000);
    expect(result.rejectedOverBudget).toEqual([]);
  });

  it("全部低于 85% 时标为 underfilled，不拿无依据高价件填预算", () => {
    const { anchors, composition: builds } = composition(1000000);
    const result = convergeBuildBudget(anchors, builds);

    expect(result.status).toBe("underfilled");
    expect(result.targetMinCents).toBe(850000);
    expect(result.options.map((option) => option.totalPriceCents)).toEqual([770000]);
    expect(result.notes).toContain(
      "所有可买候选都低于 85% 目标；没有用无依据的高价件强行填满预算。",
    );
  });

  it("超预算先保留更低价锚件，超支候选逐条列出", () => {
    const req = requirement({ budgetCents: 780000 });
    const cpuB: GenerationCandidateInput = {
      ...cpu,
      rawText: "AMD Ryzen 7 9800X3D",
      priceCents: 160000,
      offer: offer("cpu-b", 160000),
    };
    const gpuB: GenerationCandidateInput = {
      ...gpu,
      rawText: "RTX 5070 Ti",
      priceCents: 340000,
      offer: offer("gpu-b", 340000),
    };
    const anchors = selectAnchorCombinations(req, [cpu, cpuB, gpu, gpuB], TS);
    const builds = composeBuildCandidates(req, anchors, [
      motherboard(),
      memory(),
      storage(),
      psu(),
      cooler(),
      pcCase(),
    ]);
    const result = convergeBuildBudget(anchors, builds);

    expect(result.status).toBe("feasible");
    expect(result.options.map((option) => option.totalPriceCents)).toEqual([780000, 770000]);
    expect(result.options[0].anchor.cpu.rawText).toBe("AMD Ryzen 7 9800X3D");
    expect(result.options[0].anchor.gpu.rawText).toBe("RTX 5070");
    expect(result.options[1].anchor.cpu.rawText).toBe("AMD Ryzen 7 9700X");
    expect(result.options[1].anchor.gpu.rawText).toBe("RTX 5070");
    expect(result.rejectedOverBudget.map((entry) => entry.totalPriceCents)).toEqual([
      800000, 790000,
    ]);
    expect(result.rejectedOverBudget.map((entry) => entry.overBudgetCents)).toEqual([20000, 10000]);
  });

  it("没有候选落在预算内时返回 infeasible 和最低观察价", () => {
    const req = requirement({ budgetCents: 760000 });
    const anchors = selectAnchorCombinations(req, [cpu, gpu], TS);
    const builds = composeBuildCandidates(req, anchors, [
      motherboard(),
      memory(),
      storage(),
      psu(),
      cooler(),
      pcCase(),
    ]);
    const result = convergeBuildBudget(anchors, builds);

    expect(result.status).toBe("infeasible");
    expect(result.options).toEqual([]);
    expect(result.minimumObservedPriceCents).toBe(770000);
    expect(result.minimumFeasiblePriceCents).toBeNull();
    expect(result.notes).toContain(
      "没有兼容候选落在计划预算内；最低观察价也已返回，不能编造更便宜方案。",
    );
  });

  it("同样输入两次预算收敛结果逐字节一致", () => {
    const { anchors, composition: builds } = composition();

    expect(JSON.stringify(convergeBuildBudget(anchors, builds))).toBe(
      JSON.stringify(convergeBuildBudget(anchors, builds)),
    );
  });
});

describe("F1-10 1–3 档生成输出", () => {
  it("返回 feasible、逐件理由与 H=0 的生成方案", () => {
    const req = requirement();
    const result = generateBuildOptions({
      requirement: req,
      cpuGpuCandidates: [cpu, gpu],
      componentCandidates: [motherboard(), memory(), storage(), psu(), cooler(), pcCase()],
    });

    expect(result.status).toBe("feasible");
    expect(result.options).toHaveLength(1);
    expect(result.options[0].tier).toBe("balanced");
    expect(result.options[0].reasons).toHaveLength(8);
    expect(result.options[0].reasons[0]).toEqual({
      category: "cpu",
      reason: "满足用途的 8 核 / 16 线程目标，价格在计划区间内。",
    });
    expect(result.options[0].audit.violationGroups.hard).toEqual([]);
    expect(result.minimumBudgetCents).toBe(770000);
    expect(result.requirement).toBe(req);
  });

  it("保 CPU 档与均衡档重复时去重，最多输出三档", () => {
    const req = requirement({ budgetCents: 850000 });
    const cpuStrong: GenerationCandidateInput = {
      ...cpu,
      rawText: "16 核 CPU",
      priceCents: 160000,
      declared: { ...cpu.declared, cores: 16, threads: 32 },
      offer: offer("cpu-strong", 160000),
    };
    const gpuWeak: GenerationCandidateInput = {
      ...gpu,
      rawText: "12GB 显卡",
      priceCents: 280000,
      offer: offer("gpu-weak", 280000),
    };
    const gpuStrong: GenerationCandidateInput = {
      ...gpu,
      rawText: "16GB 显卡",
      priceCents: 360000,
      declared: { ...gpu.declared, vramGb: 16 },
      offer: offer("gpu-strong", 360000),
    };

    const result = generateBuildOptions({
      requirement: req,
      cpuGpuCandidates: [cpu, cpuStrong, gpuWeak, gpuStrong],
      componentCandidates: [motherboard(), memory(), storage(), psu(), cooler(), pcCase()],
    });

    expect(result.status).toBe("feasible");
    expect(result.options.map((option) => option.tier)).toEqual(["balanced", "gpu"]);
    expect(new Set(result.options.map((option) => option.build.id)).size).toBe(2);
    expect(result.options.every((option) => option.audit.violationGroups.hard.length === 0)).toBe(
      true,
    );
  });

  it("没有预算内兼容方案时返回 infeasible 和最低观察价", () => {
    const result = generateBuildOptions({
      requirement: requirement({ budgetCents: 760000 }),
      cpuGpuCandidates: [cpu, gpu],
      componentCandidates: [motherboard(), memory(), storage(), psu(), cooler(), pcCase()],
    });

    expect(result.status).toBe("infeasible");
    expect(result.options).toEqual([]);
    expect(result.minimumBudgetCents).toBe(770000);
    expect(result.gaps[0].description).toContain("不能编造更便宜方案");
  });

  it("同样输入两次完整生成结果逐字节一致", () => {
    const input = {
      requirement: requirement(),
      cpuGpuCandidates: [cpu, gpu],
      componentCandidates: [motherboard(), memory(), storage(), psu(), cooler(), pcCase()],
    };

    expect(JSON.stringify(generateBuildOptions(input))).toBe(
      JSON.stringify(generateBuildOptions(input)),
    );
  });
});
