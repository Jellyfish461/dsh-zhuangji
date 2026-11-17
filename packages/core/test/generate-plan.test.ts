import { describe, expect, it } from "vitest";

import type { Requirement } from "../src/model/index.ts";
import { createGenerationSearchPlan } from "../src/generate/plan.ts";

const NOW = "2026-10-22T12:00:00+08:00";

function requirement(): Requirement {
  return {
    budgetCents: 1200000,
    budgetFlexibility: "hard",
    usageWeights: { gaming: 0.7, streaming: 0.3 },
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

describe("F1 平台实时搜索计划", () => {
  it("平台顺序和价格时效明确", () => {
    const plan = createGenerationSearchPlan(requirement(), NOW);

    expect(plan.asOf).toBe(NOW);
    expect(plan.platforms.map((platform) => platform.label)).toEqual([
      "京东",
      "淘宝",
      "天猫",
      "拼多多",
      "抖音商城",
      "什么值得买",
    ]);
    expect(plan.priceMaxAgeHours).toBe(24);
    expect(plan.rules).toContain("什么值得买只用于发现型号和价格线索，不能作为最终成交价来源。");
  });

  it("先 CPU/GPU，再其余六类，八品类任务齐全", () => {
    const plan = createGenerationSearchPlan(requirement(), NOW);

    expect(plan.anchorTasks.map((task) => task.category)).toEqual(["cpu", "gpu"]);
    expect(plan.componentTasks.map((task) => task.category)).toEqual([
      "motherboard",
      "memory",
      "storage",
      "psu",
      "cooler",
      "case",
    ]);
    expect(plan.anchorTasks[0].query).toContain("游戏70%、直播30% 1440p");
    expect(plan.anchorTasks[0].query).toContain("京东、淘宝/天猫、拼多多、抖音商城");
  });

  it("候选必填品牌型号、商品页和实时价格证据", () => {
    const plan = createGenerationSearchPlan(requirement(), NOW);

    expect(plan.candidateFields).toEqual([
      "category",
      "brand",
      "model",
      "rawText",
      "priceCents",
      "declared 关键规格",
      "offer.platform",
      "offer.sourceUrl 商品详情页",
      "offer.sourceQuote 逐字价格",
      "offer.observedAt 24 小时内",
      "offer.authority S1/S2",
      "offer.priceGrade E1/E2/E3",
    ]);
    expect(plan.rules).toContain(
      "工具返回 infeasible 或缺少品类时继续搜索并重试，不得自行编写泛化配置单。",
    );
  });
});
