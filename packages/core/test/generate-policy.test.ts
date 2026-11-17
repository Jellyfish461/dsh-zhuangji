import { describe, expect, it } from "vitest";

import { BALANCE_POLICY, TARGET_PERF_POLICY, USAGE_BUDGET_POLICY } from "../src/generate/policy.ts";

describe("F1-00 至 F1-03 轻量策略表", () => {
  it("每类用途的预算比例精确合计 100%", () => {
    const totals = Object.fromEntries(
      Object.entries(USAGE_BUDGET_POLICY.shares).map(([usage, shares]) => [
        usage,
        Object.values(shares).reduce((sum, value) => sum + value, 0),
      ]),
    );

    expect(totals).toEqual({
      gaming: 100,
      esports: 100,
      videoEditing: 100,
      threeD: 100,
      coding: 100,
      aiInference: 100,
      office: 100,
      streaming: 100,
    });
  });

  it("最低预算、CPU 与显存目标无占位值且边界明确", () => {
    expect(USAGE_BUDGET_POLICY.minimumCents).toEqual({
      gaming: 300000,
      esports: 400000,
      videoEditing: 500000,
      threeD: 600000,
      coding: 350000,
      aiInference: 800000,
      office: 180000,
      streaming: 450000,
    });
    expect(TARGET_PERF_POLICY.meta.boundaryFields).toEqual(["usageWeights", "targetResolution"]);
    expect(TARGET_PERF_POLICY.cpuMinimum.videoEditing).toEqual({ cores: 8, threads: 16 });
    expect(TARGET_PERF_POLICY.gpuMinimumVramGb.aiInference).toEqual({
      "1080p": 12,
      "1440p": 16,
      "4K": 24,
      fallback: 16,
    });
  });

  it("三张表都标记 estimated、版本和更新时间", () => {
    expect([TARGET_PERF_POLICY.meta, USAGE_BUDGET_POLICY.meta, BALANCE_POLICY.meta]).toEqual([
      {
        version: "f1-target-perf@0.1.0-estimated",
        updatedAt: "2026-10-21",
        basis: "estimated",
        source: "内置用途/分辨率规划口径（不是跑分或市场数据）",
        boundaryFields: ["usageWeights", "targetResolution"],
      },
      {
        version: "f1-budget-policy@0.1.0-estimated",
        updatedAt: "2026-10-21",
        basis: "estimated",
        source: "内置用途预算比例（不是市场报价）",
        boundaryFields: ["usageWeights", "budgetFlexibility"],
      },
      {
        version: "f1-balance-policy@0.1.0-estimated",
        updatedAt: "2026-10-21",
        basis: "estimated",
        source: "内置 CPU/GPU 平衡边界（不是跑分排名）",
        boundaryFields: ["usageWeights", "targetResolution"],
      },
    ]);
  });

  it("策略对象不含 SKU、商家或价格观察字段", () => {
    const serialized = JSON.stringify({
      target: TARGET_PERF_POLICY,
      budget: USAGE_BUDGET_POLICY,
      balance: BALANCE_POLICY,
    });

    expect(serialized).not.toContain("part-");
    expect(serialized).not.toContain("priceCents");
    expect(serialized).not.toContain("sourceUrl");
  });
});
