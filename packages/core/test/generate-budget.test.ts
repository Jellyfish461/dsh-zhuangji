import { describe, expect, it } from "vitest";

import type { Requirement } from "../src/model/index.ts";
import { allocateBudget, GENERATION_BUDGET_POLICY_VERSION } from "../src/generate/budget.ts";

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

describe("F1-05 粗略预算分配", () => {
  it("游戏预算优先显卡，稳定产出八品类计划区间", () => {
    const allocation = allocateBudget(requirement());

    expect(allocation.status).toBe("feasible");
    expect(allocation.basis).toBe("estimated");
    expect(allocation.policyVersion).toBe(GENERATION_BUDGET_POLICY_VERSION);
    expect(allocation.planningBudgetCents).toBe(800000);
    expect(allocation.minimumPlanningBudgetCents).toBe(300000);
    expect(allocation.anchorOrder).toEqual(["gpu", "cpu"]);
    expect(allocation.allocations.map((item) => [item.category, item.plannedCents])).toEqual([
      ["cpu", 160000],
      ["motherboard", 72000],
      ["gpu", 320000],
      ["memory", 64000],
      ["storage", 64000],
      ["psu", 56000],
      ["cooler", 40000],
      ["case", 24000],
    ]);
    expect(allocation.allocations.find((item) => item.category === "gpu")).toEqual({
      category: "gpu",
      plannedCents: 320000,
      minCents: 272000,
      maxCents: 368000,
    });
    expect(allocation.allocations.reduce((sum, item) => sum + item.minCents, 0)).toBe(680000);
    expect(allocation.allocations.reduce((sum, item) => sum + item.maxCents, 0)).toBe(920000);
  });

  it("视频剪辑预算优先 CPU，而不是固定显卡优先", () => {
    const allocation = allocateBudget(requirement({ usageWeights: { videoEditing: 1 } }));

    expect(allocation.anchorOrder).toEqual(["cpu", "gpu"]);
    expect(allocation.allocations.find((item) => item.category === "cpu")?.plannedCents).toBe(
      240000,
    );
    expect(allocation.allocations.find((item) => item.category === "gpu")?.plannedCents).toBe(
      160000,
    );
    expect(allocation.allocations.find((item) => item.category === "memory")?.plannedCents).toBe(
      104000,
    );
  });

  it("混合用途按权重混合比例与最低规划预算", () => {
    const allocation = allocateBudget(
      requirement({ usageWeights: { gaming: 0.5, videoEditing: 0.5 } }),
    );

    expect(allocation.anchorOrder).toEqual(["gpu", "cpu"]);
    expect(allocation.minimumPlanningBudgetCents).toBe(400000);
    expect(allocation.allocations.find((item) => item.category === "gpu")?.plannedCents).toBe(
      240000,
    );
    expect(allocation.allocations.find((item) => item.category === "cpu")?.plannedCents).toBe(
      200000,
    );
    expect(allocation.allocations.find((item) => item.category === "memory")?.plannedCents).toBe(
      84000,
    );
  });

  it("预算弹性进入计划预算，但仍是 estimated", () => {
    const allocation = allocateBudget(requirement({ budgetFlexibility: "flexible10" }));

    expect(allocation.planningBudgetCents).toBe(880000);
    expect(allocation.basis).toBe("estimated");
    expect(allocation.notes).toContain(
      "计划预算已按用户允许的预算弹性放宽；最终仍需逐项展示实际来源价。",
    );
  });

  it("unlimited 不把预算当成无穷大，也不自动抬价", () => {
    const allocation = allocateBudget(requirement({ budgetFlexibility: "unlimited" }));

    expect(allocation.planningBudgetCents).toBe(800000);
    expect(allocation.notes).toContain(
      "预算无上限仍以用户给定预算作为规划中心，不自动推荐更高价方案。",
    );
  });

  it("低于最低规划预算时返回 infeasible，不编一套超预算方案", () => {
    const allocation = allocateBudget(requirement({ budgetCents: 280000 }));

    expect(allocation.status).toBe("infeasible");
    expect(allocation.minimumPlanningBudgetCents).toBe(300000);
    expect(allocation.allocations).toEqual([]);
    expect(allocation.anchorOrder).toEqual(["gpu", "cpu"]);
    expect(allocation.notes).toContain(
      "当前预算低于粗略最低规划预算；最低预算只是规划估计，仍需联网候选确认。",
    );
  });

  it("同样输入两次输出逐字节一致", () => {
    const input = requirement({ usageWeights: { coding: 0.6, gaming: 0.4 } });

    expect(JSON.stringify(allocateBudget(input))).toBe(JSON.stringify(allocateBudget(input)));
  });
});
