import { describe, expect, it } from "vitest";

import type { CoreCategory, Requirement } from "../src/model/index.ts";
import {
  createEstimateDraft,
  type ConfirmedQuoteInput,
  type MarketEstimateCandidateInput,
} from "../src/generate/estimates.ts";
import { allocateBudget } from "../src/generate/budget.ts";
import type { CandidateOfferSource } from "../src/generate/anchors.ts";

const NOW = "2026-11-01T12:00:00+08:00";
const PUBLISHED = "2026-10-30T08:00:00+08:00";

function requirement(): Requirement {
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
  };
}

function offer(_category: CoreCategory, priceCents: number): CandidateOfferSource {
  return {
    sourceId: "jd-listing",
    sourceUrl: "https://item.jd.com/100012043978.html",
    sourceQuote: `页面价 ¥${priceCents / 100}，现货`,
    authority: "S2-curated",
    priceGrade: "E2",
    platform: "jd",
    observedAt: NOW,
  };
}

function estimate(
  category: CoreCategory,
  brand: string,
  model: string,
  declared: Record<string, unknown>,
): MarketEstimateCandidateInput {
  const planned = allocateBudget(requirement()).allocations.find(
    (entry) => entry.category === category,
  )!.plannedCents;
  return {
    category,
    brand,
    model,
    rawText: `${brand} ${model}`,
    estimatedMinCents: Math.round(planned * 0.95),
    estimatedMaxCents: Math.round(planned * 1.05),
    declared,
    sourceUrl: "https://post.smzdm.com/p/example-daily-price/",
    sourceTitle: "2026 年 10 月 30 日硬件行情日报",
    sourceQuote: `${model} 2026-10-30 行情价 ${(planned * 0.95) / 100}–${(planned * 1.05) / 100} 元`,
    publishedAt: PUBLISHED,
  };
}

function estimates(): MarketEstimateCandidateInput[] {
  return [
    estimate("cpu", "AMD", "Ryzen 7 9700X", {
      socket: "AM5",
      cores: 8,
      threads: 16,
      tdpW: 120,
      hasIgpu: true,
      memoryTypes: ["DDR5"],
    }),
    estimate("gpu", "NVIDIA", "RTX 5070", {
      chipset: "RTX 5070",
      vramGb: 12,
      lengthMm: 300,
      powerConnectors: ["8pin", "8pin"],
      tdpW: 250,
    }),
    estimate("motherboard", "ASUS", "B650M", {
      socket: "AM5",
      formFactor: "MATX",
      memoryType: "DDR5",
      memorySlots: 4,
      m2Slots: 2,
    }),
    estimate("memory", "Kingston", "FURY DDR5 32GB", {
      memoryType: "DDR5",
      totalCapacityGb: 32,
      kitCount: 2,
      perStickGb: 16,
      speedMts: 6000,
    }),
    estimate("storage", "Kingston", "NV3 1TB", {
      interface: "NVMe",
      capacityGb: 1000,
    }),
    estimate("psu", "Seasonic", "FOCUS GX-750", {
      wattageW: 750,
      lengthMm: 150,
      connectors: ["8pin", "8pin", "8pin"],
    }),
    estimate("cooler", "DeepCool", "AK620", {
      type: "air",
      tdpRatingW: 220,
      heightMm: 150,
      supportedSockets: ["AM5"],
    }),
    estimate("case", "Lian Li", "A3", {
      supportedFormFactors: ["ATX", "MATX", "ITX"],
      maxGpuLengthMm: 350,
      maxCoolerHeightMm: 170,
      radiatorSupport: [240, 360],
    }),
  ];
}

function quotes(): ConfirmedQuoteInput[] {
  return estimates().map((candidate) => ({
    category: candidate.category,
    brand: candidate.brand,
    model: candidate.model,
    priceCents: Math.round((candidate.estimatedMinCents + candidate.estimatedMaxCents) / 2),
    offer: offer(
      candidate.category,
      Math.round((candidate.estimatedMinCents + candidate.estimatedMaxCents) / 2),
    ),
  }));
}

describe("F1 v1.10 行情估算与逐件确认", () => {
  it("先生成八件估算草案，估算区间不进入 BuildItem.priceCents", () => {
    const analysis = createEstimateDraft(requirement(), estimates(), [], NOW);

    expect(analysis.draft?.status).toBe("estimated");
    expect(analysis.draft?.build.items).toHaveLength(8);
    expect(analysis.draft?.build.items.every((item) => item.priceCents === null)).toBe(true);
    expect(analysis.draft?.estimates).toHaveLength(8);
    expect(analysis.draft?.confirmedCategories).toEqual([]);
    expect(analysis.draft?.pendingCategories).toEqual([
      "gpu",
      "cpu",
      "motherboard",
      "memory",
      "storage",
      "psu",
      "cooler",
      "case",
    ]);
    expect(analysis.draft?.nextConfirmCategory).toBe("gpu");
  });

  it("确认 GPU 后进入 collectingQuotes，只把确认价写入 priceCents", () => {
    const gpuQuote = quotes().find((quote) => quote.category === "gpu")!;
    const analysis = createEstimateDraft(requirement(), estimates(), [gpuQuote], NOW);

    expect(analysis.draft?.status).toBe("collectingQuotes");
    expect(analysis.draft?.confirmedCategories).toEqual(["gpu"]);
    expect(analysis.draft?.nextConfirmCategory).toBe("cpu");
    expect(analysis.draft?.build.items.find((item) => item.category === "gpu")?.priceCents).toBe(
      gpuQuote.priceCents,
    );
    expect(
      analysis.draft?.build.items
        .filter((item) => item.category !== "gpu")
        .every((item) => item.priceCents === null),
    ).toBe(true);
    expect(analysis.draft?.build.totalIsComplete).toBe(false);
  });

  it("八件全部确认后进入 ready，totalIsComplete=true", () => {
    const confirmed = quotes();
    const analysis = createEstimateDraft(requirement(), estimates(), confirmed, NOW);

    expect(analysis.draft?.status).toBe("ready");
    expect(analysis.draft?.pendingCategories).toEqual([]);
    expect(analysis.draft?.nextConfirmCategory).toBeNull();
    expect(analysis.draft?.build.totalIsComplete).toBe(true);
    expect(analysis.draft?.build.knownTotalCents).toBe(
      confirmed.reduce((sum, quote) => sum + quote.priceCents, 0),
    );
  });

  it("旧日报、型号不一致和旧平台报价都带原因拒绝", () => {
    const oldEstimate = {
      ...estimates()[0],
      publishedAt: "2026-10-20T08:00:00+08:00",
    };
    const valid = estimates();
    const mismatch = {
      ...quotes().find((quote) => quote.category === "gpu")!,
      model: "RTX 5080",
    };
    const staleQuote = {
      ...quotes().find((quote) => quote.category === "gpu")!,
      offer: {
        ...offer("gpu", 320000),
        observedAt: "2026-10-31T00:00:00+08:00",
      },
    };
    const estimateAnalysis = createEstimateDraft(
      requirement(),
      [oldEstimate, ...valid.slice(1)],
      [],
      NOW,
    );
    const quoteAnalysis = createEstimateDraft(requirement(), valid, [mismatch, staleQuote], NOW);

    expect(estimateAnalysis.rejectedEstimates).toEqual([
      {
        candidate: oldEstimate,
        reason: "行情发布时间超过 7 天，不能用于估算",
      },
    ]);
    expect(quoteAnalysis.rejectedQuotes.map((entry) => entry.reason)).toEqual([
      "确认报价的品牌型号与当前草案不一致；请重新选择候选",
      "报价已超过 24 小时，不是实时价格；请重新打开商品页采集",
    ]);
  });

  it("整机配置文章和套装总价不能反推单品行情", () => {
    const cpu = estimates()[0];
    const fromBuildArticle = {
      ...cpu,
      sourceTitle: "2026 年 11 月电脑配置推荐",
    };
    const fromBundleTotal = {
      ...cpu,
      sourceTitle: "2026 年 11 月 CPU 行情日报",
      sourceQuote: "i7-14700F + 微星主板套装总价 2886 元",
    };
    const analysis = createEstimateDraft(
      requirement(),
      [fromBuildArticle, fromBundleTotal, ...estimates().slice(1)],
      [],
      NOW,
    );

    expect(analysis.rejectedEstimates.map((entry) => entry.reason)).toEqual([
      "行情来源是整机/套装/多型号横评文章，不能从中反推单品价格",
      "sourceQuote 是整机/套装总价，不能按比例拆成单品行情",
    ]);
  });

  it("单品类超出计划区间时仍可按整机总预算进入草案", () => {
    const highMemory = {
      ...estimates().find((candidate) => candidate.category === "memory")!,
      estimatedMinCents: 110000,
      estimatedMaxCents: 128900,
      sourceQuote: "Kingston FURY DDR5 32GB 2026-10-30 行情价 1100–1289 元",
    };
    const analysis = createEstimateDraft(
      requirement(),
      [...estimates().filter((candidate) => candidate.category !== "memory"), highMemory],
      [],
      NOW,
    );

    expect(analysis.draft).not.toBeNull();
    expect(
      analysis.draft?.estimates.find((estimate) => estimate.category === "memory")
        ?.estimatedMaxCents,
    ).toBe(128900);
    expect(analysis.estimatedTotalMaxCents).toBe(901700);
  });

  it("CPU+主板套装作为原子价格单元，只计一次总价", () => {
    const standalone = estimates().filter(
      (candidate) => candidate.category !== "cpu" && candidate.category !== "motherboard",
    );
    const bundleQuote = "2026-10-30 Ryzen 7 9700X + B650M 套装 2200–2350 元";
    const bundleMembers = [
      {
        ...estimates().find((candidate) => candidate.category === "cpu")!,
        bundleId: "cpu-board",
        estimatedMinCents: 220000,
        estimatedMaxCents: 235000,
        sourceQuote: bundleQuote,
        sourceTitle: "2026 年 11 月板 U 套装行情",
      },
      {
        ...estimates().find((candidate) => candidate.category === "motherboard")!,
        bundleId: "cpu-board",
        estimatedMinCents: 220000,
        estimatedMaxCents: 235000,
        sourceQuote: bundleQuote,
        sourceTitle: "2026 年 11 月板 U 套装行情",
      },
    ];
    const confirmed = {
      category: "cpu" as const,
      bundleId: "cpu-board",
      brand: "AMD + ASUS",
      model: "Ryzen 7 9700X + B650M",
      priceCents: 230000,
      offer: offer("cpu", 230000),
    };
    const analysis = createEstimateDraft(
      requirement(),
      [...standalone, ...bundleMembers],
      [confirmed],
      NOW,
    );
    const bundleEstimate = analysis.draft?.estimates.find(
      (estimate) => estimate.bundleId === "cpu-board",
    );

    expect(bundleEstimate?.includedCategories).toEqual(["cpu", "motherboard"]);
    expect(bundleEstimate?.estimatedMinCents).toBe(220000);
    expect(bundleEstimate?.estimatedMaxCents).toBe(235000);
    expect(analysis.draft?.confirmedCategories).toEqual(["cpu", "motherboard"]);
    expect(analysis.draft?.build.knownTotalCents).toBe(230000);
    // 套装总价写进每个成员，但合计只计一次
    const bundleItems = analysis.draft?.build.items.filter(
      (item) => item.bundleId === "cpu-board",
    );
    expect(bundleItems).toHaveLength(2);
    expect(bundleItems?.map((item) => item.priceCents)).toEqual([230000, 230000]);
    expect(analysis.draft?.build.totalIsComplete).toBe(false);
  });

  it("套装确认的成员品牌型号与草案不一致 → 拒绝", () => {
    const standalone = estimates().filter(
      (candidate) => candidate.category !== "cpu" && candidate.category !== "motherboard",
    );
    const bundleQuote = "2026-10-30 Ryzen 7 9700X + B650M 套装 2200–2350 元";
    const bundleMembers = [
      {
        ...estimates().find((candidate) => candidate.category === "cpu")!,
        bundleId: "cpu-board",
        estimatedMinCents: 220000,
        estimatedMaxCents: 235000,
        sourceQuote: bundleQuote,
        sourceTitle: "2026 年 11 月板 U 套装行情",
      },
      {
        ...estimates().find((candidate) => candidate.category === "motherboard")!,
        bundleId: "cpu-board",
        estimatedMinCents: 220000,
        estimatedMaxCents: 235000,
        sourceQuote: bundleQuote,
        sourceTitle: "2026 年 11 月板 U 套装行情",
      },
    ];
    const analysis = createEstimateDraft(
      requirement(),
      [...standalone, ...bundleMembers],
      [
        {
          category: "cpu",
          bundleId: "cpu-board",
          brand: "AMD",
          model: "Ryzen 7 9700X",
          priceCents: 230000,
          members: [
            { category: "cpu", brand: "AMD", model: "Ryzen 7 9700X" },
            { category: "motherboard", brand: "ASUS", model: "B850M" },
          ],
          offer: offer("cpu", 230000),
        },
      ],
      NOW,
    );

    expect(analysis.rejectedQuotes.map((entry) => entry.reason)).toEqual([
      "套装确认的成员品牌型号与当前草案不一致",
    ]);
    expect(analysis.draft?.build.knownTotalCents).toBe(0);
  });

  it("用户确认价不要求页面引用，按用户证据写入 priceRefs", () => {
    const gpuQuote = quotes().find((quote) => quote.category === "gpu")!;
    const userQuote: ConfirmedQuoteInput = {
      ...gpuQuote,
      offer: {
        sourceId: "user-confirmed",
        sourceUrl: "https://item.jd.com/100012043978.html",
        sourceQuote: "",
        authority: "unknown",
        priceGrade: "E2",
        platform: "jd",
        observedAt: NOW,
        userConfirmed: true,
      },
    };
    const analysis = createEstimateDraft(requirement(), estimates(), [userQuote], NOW);
    const gpu = analysis.draft?.build.items.find((item) => item.category === "gpu");

    expect(analysis.rejectedQuotes).toEqual([]);
    expect(analysis.draft?.status).toBe("collectingQuotes");
    expect(gpu?.priceCents).toBe(gpuQuote.priceCents);
    expect(gpu?.priceRefs[0]?.sourceKind).toBe("user");
  });

  it("sourceQuote 只有部分型号 / 没有日期 / 价格不一致 → 拒绝", () => {
    const base = estimates();
    const gpu = base.find((candidate) => candidate.category === "gpu")!;
    const partialModel = {
      ...gpu,
      model: "RTX 5070 Ti",
      sourceQuote: "2026-10-30 RTX 5070 行情价 3800–4000 元",
    };
    const noDate = {
      ...gpu,
      sourceQuote: "RTX 5070 行情价 3800–4000 元",
    };
    const wrongPrice = {
      ...gpu,
      sourceQuote: "2026-10-30 RTX 5070 行情价 3100–3300 元",
    };
    const analysis = createEstimateDraft(
      requirement(),
      [partialModel, noDate, wrongPrice, ...base.filter((candidate) => candidate.category !== "gpu")],
      [],
      NOW,
    );

    expect(analysis.rejectedEstimates.map((entry) => entry.reason)).toEqual([
      "sourceQuote 未同时包含该配件的完整型号",
      "sourceQuote 未在同一段原文中包含页面发布时间",
      "sourceQuote 中的价格与估算区间不一致",
    ]);
    expect(analysis.draft).toBeNull();
  });

  it("最多给出三条完整路线及预算上界状态", () => {
    const base = estimates();
    const cpuB = {
      ...base.find((candidate) => candidate.category === "cpu")!,
      model: "Ryzen 9 9900X",
      estimatedMinCents: 190000,
      estimatedMaxCents: 200000,
      sourceQuote: "2026-10-30 Ryzen 9 9900X 行情价 1900–2000 元",
    };
    const gpuB = {
      ...base.find((candidate) => candidate.category === "gpu")!,
      model: "RTX 5070 Ti",
      estimatedMinCents: 360000,
      estimatedMaxCents: 380000,
      sourceQuote: "2026-10-30 RTX 5070 Ti 行情价 3600–3800 元",
    };
    const analysis = createEstimateDraft(requirement(), [...base, cpuB, gpuB], [], NOW);

    expect(analysis.draft?.options).toHaveLength(3);
    expect(analysis.draft?.options.map((option) => option.label)).toEqual([
      "balanced",
      "cpu",
      "gpu",
    ]);
    expect(analysis.draft?.selectedOptionId).toBe("estimate-option-1");
    expect(
      analysis.draft?.options.filter(
        (option) => option.estimatedMaxCents < option.estimatedMinCents,
      ),
    ).toEqual([]);
  });

  it("同样输入两次输出逐字节一致", () => {
    const input = quotes().slice(0, 3);

    expect(JSON.stringify(createEstimateDraft(requirement(), estimates(), input, NOW))).toBe(
      JSON.stringify(createEstimateDraft(requirement(), estimates(), input, NOW)),
    );
  });
});
