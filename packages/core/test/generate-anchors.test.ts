import { describe, expect, it } from "vitest";

import type { Requirement } from "../src/model/index.ts";
import {
  selectAnchorCombinations,
  type GenerationCandidateInput,
} from "../src/generate/anchors.ts";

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

function cpu(
  name: string,
  priceCents: number,
  cores: number,
  threads: number,
  overrides: Partial<GenerationCandidateInput> = {},
): GenerationCandidateInput {
  return {
    category: "cpu",
    brand: "AMD",
    model: name,
    rawText: name,
    priceCents,
    declared: {
      socket: "AM5",
      cores,
      threads,
      tdpW: 120,
      hasIgpu: true,
      memoryTypes: ["DDR5"],
      generation: "Zen5",
    },
    offer: {
      sourceId: "amd",
      sourceUrl: "https://item.jd.com/100012043978.html",
      sourceQuote: `${name} 当前售价 ¥${priceCents / 100}`,
      authority: "S1-official",
      priceGrade: "E1",
      platform: "jd",
      observedAt: TS,
    },
    ...overrides,
  };
}

function gpu(
  name: string,
  priceCents: number,
  vramGb: number,
  overrides: Partial<GenerationCandidateInput> = {},
): GenerationCandidateInput {
  return {
    category: "gpu",
    brand: "NVIDIA",
    model: name,
    rawText: name,
    priceCents,
    declared: {
      chipset: name,
      vramGb,
      lengthMm: 300,
      thicknessSlots: 3,
      powerConnectors: ["8pin", "8pin"],
      tdpW: 250,
    },
    offer: {
      sourceId: "nvidia",
      sourceUrl: "https://item.jd.com/100012043978.html",
      sourceQuote: `${name} 当前售价 ¥${priceCents / 100}`,
      authority: "S1-official",
      priceGrade: "E1",
      platform: "jd",
      observedAt: TS,
    },
    ...overrides,
  };
}

describe("F1-06 CPU/GPU 锚件", () => {
  const cpuA = cpu("cpu-a", 150000, 6, 12);
  const cpuB = cpu("cpu-b", 180000, 8, 16);
  const gpuA = gpu("gpu-a", 320000, 12);
  const gpuC = gpu("gpu-c", 300000, 12);
  const gpuB = gpu("gpu-b", 350000, 16);

  it("按用途/分辨率设最低规格并生成最多 9 组锚件", () => {
    const selection = selectAnchorCombinations(requirement(), [cpuA, cpuB, gpuA, gpuC, gpuB], TS);

    expect(selection.status).toBe("ok");
    expect(selection.target).toEqual({
      dominantUsage: "gaming",
      minCores: 6,
      minThreads: 12,
      minVramGb: 12,
      basis: "estimated",
    });
    expect(selection.candidates.cpu.map((candidate) => candidate.rawText)).toEqual([
      "cpu-a",
      "cpu-b",
    ]);
    expect(selection.candidates.gpu.map((candidate) => candidate.rawText)).toEqual([
      "gpu-a",
      "gpu-c",
      "gpu-b",
    ]);
    expect(selection.combinations).toHaveLength(6);
    expect(selection.minimumCombinedPriceCents).toBe(450000);
    expect(selection.notes).toContain("组合只代表进入下一步兼容性搜索的锚件，尚未证明整机可买。");
  });

  it("最多保留 3×3 共 9 组，不把联网候选无限展开", () => {
    const cpus = [150000, 160000, 170000, 180000].map((price, index) =>
      cpu(`cpu-${index}`, price, 8, 16),
    );
    const gpus = [300000, 310000, 320000, 330000].map((price, index) =>
      gpu(`gpu-${index}`, price, 16),
    );

    const selection = selectAnchorCombinations(requirement(), [...cpus, ...gpus], TS);

    expect(selection.candidates.cpu).toHaveLength(3);
    expect(selection.candidates.gpu).toHaveLength(3);
    expect(selection.combinations).toHaveLength(9);
  });

  it("4K 游戏提高显存目标，12GB 候选不进入锚件", () => {
    const selection = selectAnchorCombinations(
      requirement({ targetResolution: "4K" }),
      [cpuA, gpuA, gpuB],
      TS,
    );

    expect(selection.target.minVramGb).toBe(16);
    expect(selection.candidates.gpu.map((candidate) => candidate.rawText)).toEqual(["gpu-b"]);
    expect(selection.rejected.some((entry) => entry.reason.includes("显存低于目标"))).toBe(true);
  });

  it("S3、搜索页、缺价和低规格候选带原因拒绝", () => {
    const s3 = gpu("gpu-s3", 320000, 12, {
      offer: {
        sourceId: "aggregator",
        sourceUrl: "https://item.jd.com/100000000001.html",
        sourceQuote: "gpu-s3 当前售价 ¥3200",
        authority: "S3-aggregator",
        priceGrade: "E3",
        platform: "jd",
        observedAt: TS,
      },
    });
    const searchPage = gpu("gpu-search", 320000, 12, {
      offer: {
        sourceId: "search",
        sourceUrl: "https://www.bing.com/search?q=gpu",
        sourceQuote: "搜索结果",
        authority: "S1-official",
        priceGrade: "E1",
        platform: "jd",
        observedAt: TS,
      },
    });
    const noPrice = gpu("gpu-no-price", 320000, 12, { priceCents: null });
    const weakCpu = cpu("cpu-weak", 150000, 4, 8);

    const selection = selectAnchorCombinations(
      requirement(),
      [s3, searchPage, noPrice, weakCpu],
      TS,
    );

    expect(selection.status).toBe("insufficient");
    expect(selection.rejected.map((entry) => entry.reason)).toEqual([
      "成交价候选只接受 S1-official / S2-curated；S3/unknown 只能作搜索线索",
      "offer.sourceUrl 不能是搜索结果页",
      "priceCents 必须是正整数（分）",
      "CPU 低于估算目标：至少 6 核 / 12 线程",
    ]);
  });

  it("超过品类计划上限的候选显式拒绝，不静默消失", () => {
    const expensiveGpu = gpu("gpu-expensive", 400000, 16);

    const selection = selectAnchorCombinations(requirement(), [cpuA, expensiveGpu], TS);

    expect(selection.status).toBe("insufficient");
    expect(selection.rejected).toEqual([
      {
        candidate: expensiveGpu,
        reason: "GPU 报价超过该品类计划上限 368000 分",
      },
    ]);
  });

  it("缺品牌或型号的候选不能进入最终配置", () => {
    const noBrand = { ...cpuA, brand: "" };
    const noModel = { ...gpuA, model: "" };

    const selection = selectAnchorCombinations(requirement(), [noBrand, noModel], TS);

    expect(selection.status).toBe("insufficient");
    expect(selection.rejected.map((entry) => entry.reason)).toEqual([
      "brand 必须是明确品牌名",
      "model 必须是明确商品型号",
    ]);
  });

  it("同样候选两次输出逐字节一致", () => {
    const inputs = [cpuA, cpuB, gpuA, gpuC, gpuB];

    expect(JSON.stringify(selectAnchorCombinations(requirement(), inputs, TS))).toBe(
      JSON.stringify(selectAnchorCombinations(requirement(), inputs, TS)),
    );
  });
});
