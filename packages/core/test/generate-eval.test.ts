import { describe, expect, it } from "vitest";

import type { Requirement, Usage } from "../src/model/index.ts";
import {
  selectAnchorCombinations,
  type GenerationCandidateInput,
} from "../src/generate/anchors.ts";
import { allocateBudget } from "../src/generate/budget.ts";
import type { ComponentCandidateInput } from "../src/generate/components.ts";
import { generateBuildOptions } from "../src/generate/pipeline.ts";
import { TARGET_PERF_POLICY } from "../src/generate/policy.ts";

const TS = "2026-10-21T12:00:00+08:00";

const BUDGETS = [300000, 600000, 1200000, 2000000] as const;
const USAGES = ["gaming", "videoEditing", "aiInference", "coding", "office"] as const;

const CASES = [
  { usage: "gaming", budget: 300000, expected: "feasible", minimum: 300000 },
  { usage: "gaming", budget: 600000, expected: "feasible", minimum: 300000 },
  { usage: "gaming", budget: 1200000, expected: "feasible", minimum: 300000 },
  { usage: "gaming", budget: 2000000, expected: "feasible", minimum: 300000 },
  { usage: "videoEditing", budget: 300000, expected: "infeasible", minimum: 500000 },
  { usage: "videoEditing", budget: 600000, expected: "feasible", minimum: 600000 },
  { usage: "videoEditing", budget: 1200000, expected: "feasible", minimum: 1200000 },
  { usage: "videoEditing", budget: 2000000, expected: "feasible", minimum: 2000000 },
  { usage: "aiInference", budget: 300000, expected: "infeasible", minimum: 800000 },
  { usage: "aiInference", budget: 600000, expected: "infeasible", minimum: 800000 },
  { usage: "aiInference", budget: 1200000, expected: "feasible", minimum: 1200000 },
  { usage: "aiInference", budget: 2000000, expected: "feasible", minimum: 2000000 },
  { usage: "coding", budget: 300000, expected: "infeasible", minimum: 350000 },
  { usage: "coding", budget: 600000, expected: "feasible", minimum: 600000 },
  { usage: "coding", budget: 1200000, expected: "feasible", minimum: 1200000 },
  { usage: "coding", budget: 2000000, expected: "feasible", minimum: 2000000 },
  { usage: "office", budget: 300000, expected: "feasible", minimum: 300000 },
  { usage: "office", budget: 600000, expected: "feasible", minimum: 600000 },
  { usage: "office", budget: 1200000, expected: "feasible", minimum: 1200000 },
  { usage: "office", budget: 2000000, expected: "feasible", minimum: 2000000 },
] as const;

function resolutionFor(usage: Usage): Requirement["targetResolution"] {
  if (usage === "office") return "1080p";
  if (usage === "videoEditing") return "4K";
  return "1440p";
}

function requirement(usage: Usage, budgetCents: number): Requirement {
  return {
    budgetCents,
    budgetFlexibility: "hard",
    usageWeights: { [usage]: 1 },
    targetResolution: resolutionFor(usage),
    targetRefreshHz: usage === "gaming" ? 165 : 60,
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
  };
}

function offer(name: string, priceCents: number) {
  return {
    sourceId: "eval-official-shop",
    sourceUrl: "https://item.jd.com/100012043978.html",
    sourceQuote: `${name} 当前售价 ¥${priceCents / 100}`,
    authority: "S2-curated" as const,
    priceGrade: "E2" as const,
    platform: "jd" as const,
    observedAt: TS,
  };
}

function candidatesFor(
  usage: Usage,
  req: Requirement,
): {
  cpuGpuCandidates: GenerationCandidateInput[];
  componentCandidates: ComponentCandidateInput[];
} {
  const allocation = allocateBudget(req);
  const price = (category: "cpu" | "gpu" | ComponentCandidateInput["category"]) =>
    allocation.allocations.find((entry) => entry.category === category)?.plannedCents ?? 0;
  const cpuTarget = TARGET_PERF_POLICY.cpuMinimum[usage];
  const vram =
    TARGET_PERF_POLICY.gpuMinimumVramGb[usage][
      req.targetResolution === "unspecified" ? "fallback" : req.targetResolution
    ];
  const cpuPrice = price("cpu");
  const gpuPrice = price("gpu");
  const cpu: GenerationCandidateInput = {
    category: "cpu",
    brand: "AMD",
    model: `${usage} CPU`,
    rawText: `${usage} CPU`,
    priceCents: cpuPrice,
    declared: {
      socket: "AM5",
      cores: cpuTarget.cores,
      threads: cpuTarget.threads,
      tdpW: 120,
      hasIgpu: true,
      memoryTypes: ["DDR5"],
      generation: "Zen5",
    },
    offer: offer(`${usage}-cpu`, cpuPrice),
  };
  const gpu: GenerationCandidateInput = {
    category: "gpu",
    brand: "NVIDIA",
    model: `${usage} GPU`,
    rawText: `${usage} GPU`,
    priceCents: gpuPrice,
    declared: {
      chipset: `${usage} GPU`,
      vramGb: vram,
      lengthMm: 300,
      thicknessSlots: 2,
      powerConnectors: ["8pin", "8pin"],
      tdpW: 250,
    },
    offer: offer(`${usage}-gpu`, gpuPrice),
  };
  const component = (
    category: ComponentCandidateInput["category"],
    declared: Record<string, unknown>,
  ): ComponentCandidateInput => {
    const componentPrice = price(category);
    return {
      category,
      brand: "TestBrand",
      model: `${usage} ${category}`,
      rawText: `${usage} ${category}`,
      priceCents: componentPrice,
      declared,
      offer: offer(`${usage}-${category}`, componentPrice),
    };
  };
  return {
    cpuGpuCandidates: [cpu, gpu],
    componentCandidates: [
      component("motherboard", {
        socket: "AM5",
        chipset: "B650",
        formFactor: "MATX",
        memoryType: "DDR5",
        memorySlots: 4,
        m2Slots: 2,
        hasFrontUsbC: true,
      }),
      component("memory", {
        memoryType: "DDR5",
        totalCapacityGb: 32,
        kitCount: 2,
        perStickGb: 16,
        speedMts: 6000,
        casLatency: 30,
      }),
      component("storage", {
        interface: "NVMe",
        capacityGb: 1000,
        pcieVersion: 4,
      }),
      component("psu", {
        wattageW: 850,
        efficiency: "80Plus Gold",
        modular: "full",
        lengthMm: 150,
        connectors: ["8pin", "8pin", "8pin"],
      }),
      component("cooler", {
        type: "air",
        tdpRatingW: 220,
        heightMm: 150,
        radiatorSizeMm: null,
        supportedSockets: ["AM5"],
      }),
      component("case", {
        supportedFormFactors: ["ATX", "MATX", "ITX"],
        maxGpuLengthMm: 350,
        maxCoolerHeightMm: 170,
        radiatorSupport: [240, 360],
        includedFans: 3,
      }),
    ],
  };
}

describe("F1-12 四档预算 × 五类用途", () => {
  it("评测矩阵定义精确为 4×5", () => {
    expect(BUDGETS).toEqual([300000, 600000, 1200000, 2000000]);
    expect(USAGES).toEqual(["gaming", "videoEditing", "aiInference", "coding", "office"]);
    expect(CASES).toHaveLength(20);
  });

  it.each(CASES)("$usage / $budget 分 → $expected", ({ usage, budget, expected, minimum }) => {
    const req = requirement(usage, budget);
    const available = allocateBudget(req);
    const input =
      available.status === "infeasible"
        ? { cpuGpuCandidates: [], componentCandidates: [] }
        : candidatesFor(usage, req);
    const result = generateBuildOptions({
      requirement: req,
      cpuGpuCandidates: input.cpuGpuCandidates,
      componentCandidates: input.componentCandidates,
    });

    expect(result.status).toBe(expected);
    if (expected === "infeasible") {
      expect(result.options).toEqual([]);
      expect(result.minimumBudgetCents).toBe(minimum);
      return;
    }
    expect(result.options).toHaveLength(1);
    expect(result.options[0].build.knownTotalCents).toBe(budget);
    expect(result.options[0].audit.violationGroups.hard).toEqual([]);
    expect(result.options[0].reasons).toHaveLength(8);
    expect(result.minimumBudgetCents).toBe(budget);
  });

  it("代表性可行输入两次输出逐字节一致", () => {
    const req = requirement("gaming", 1200000);
    const candidates = candidatesFor("gaming", req);
    const input = { requirement: req, ...candidates };

    expect(JSON.stringify(generateBuildOptions(input))).toBe(
      JSON.stringify(generateBuildOptions(input)),
    );
    expect(
      selectAnchorCombinations(req, candidates.cpuGpuCandidates, TS).combinations,
    ).toHaveLength(1);
  });
});
