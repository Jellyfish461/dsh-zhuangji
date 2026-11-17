import { describe, expect, it } from "vitest";

import { createCompareTool } from "../src/tools/compare.ts";

describe("zhuangji_compare 工具", () => {
  it("非法 usageWeights key 不崩溃，并降级为中性比较", async () => {
    const tool = createCompareTool("unused");
    const result = (await tool.execute(
      {
        buildAText: "cpu | AMD Ryzen 5 9600X\n",
        buildBText: "cpu | AMD Ryzen 5 9600X\n",
        requirement: {
          budgetCents: 700000,
          budgetFlexibility: "flexible10",
          usageWeights: { productivity: 1 },
          targetResolution: "1440p",
          targetRefreshHz: 165,
          software: [],
          reuseCategories: [],
          upgradeIntent: "oneShot",
          timeWindow: "buyNow",
          constraints: {},
        },
      } as never,
      {} as never,
    )) as {
      comparison?: unknown;
      requirementIssues?: string[];
    };

    expect(result.comparison).toBeDefined();
    expect(result.requirementIssues).toEqual(['未知用途 "productivity"，未纳入权重。']);
  });

  it("F2-07 真实配对：9600X+5070 对 9700X+9070XT 不崩溃且给出条件分支", async () => {
    const tool = createCompareTool("unused");
    const buildA = [
      "cpu | AMD Ryzen 5 9600X 6核12线程 65W | socket=AM5; cores=6; threads=12; tdpW=65",
      "motherboard | 华硕 B650M-K AM5 MATX DDR5 | socket=AM5; chipset=B650; formFactor=MATX; memoryType=DDR5",
      "gpu | 华硕 TUF RTX 5070 显卡 12GB 长300mm 250W | vramGb=12; lengthMm=300; tdpW=250",
      "memory | 金士顿 16GB DDR5 6000 8G×2 | memoryType=DDR5; totalCapacityGb=16; kitCount=2; perStickGb=8; speedMts=6000",
      "storage | 金士顿 NV3 1TB NVMe | capacityGb=1000; interface=NVMe",
      "psu | 振华 650W 金牌 | wattageW=650; efficiency=80Plus Gold",
      "cooler | 利民 AX120 R SE 风冷 150W 高155mm | type=air; tdpRatingW=150; heightMm=155",
      "case | 先马 平头哥 M1 MATX 显卡限长330mm 散热限高160mm | maxGpuLengthMm=330; maxCoolerHeightMm=160; supportedFormFactors=MATX",
    ].join("\n");
    const buildB = [
      "cpu | AMD Ryzen 7 9700X 8核16线程 65W | socket=AM5; cores=8; threads=16; tdpW=65",
      "motherboard | 华硕 B650M-PLUS AM5 MATX DDR5 | socket=AM5; chipset=B650; formFactor=MATX; memoryType=DDR5",
      "gpu | 瀚铠 RX9070XT 16G 超合金 16GB 长326.66mm 304W | vramGb=16; lengthMm=326.66; tdpW=304",
      "memory | 金士顿 32GB DDR5 6000 16G×2 | memoryType=DDR5; totalCapacityGb=32; kitCount=2; perStickGb=16; speedMts=6000",
      "storage | 金士顿 NV3 1TB NVMe | capacityGb=1000; interface=NVMe",
      "psu | 振华 750W 金牌 | wattageW=750; efficiency=80Plus Gold",
      "cooler | 利民 PA120 SE 风冷 220W 高155mm | type=air; tdpRatingW=220; heightMm=155",
      "case | 先马 平头哥 M1 MATX 显卡限长330mm 散热限高160mm | maxGpuLengthMm=330; maxCoolerHeightMm=160; supportedFormFactors=MATX",
    ].join("\n");
    const result = (await tool.execute(
      {
        buildAText: buildA,
        buildBText: buildB,
        requirement: {
          budgetCents: 1000000,
          budgetFlexibility: "flexible10",
          usageWeights: { gaming: 3, videoEditing: 1 },
          targetResolution: "1440p",
          targetRefreshHz: 165,
          software: [],
          reuseCategories: [],
          upgradeIntent: "oneShot",
          timeWindow: "buyNow",
          constraints: {},
        },
      } as never,
      {} as never,
    )) as {
      comparison?: {
        diffs: Array<{ category: string }>;
        recommendation: { branches: unknown[] };
      };
    };

    expect(result.comparison).toBeDefined();
    expect(result.comparison?.recommendation.branches.length).toBeGreaterThan(0);
    expect(
      result.comparison?.diffs.some((diff) => diff.category === "gpu"),
    ).toBe(true);
    expect(
      result.comparison?.diffs.some((diff) => diff.category === "cpu"),
    ).toBe(true);
  });
});
