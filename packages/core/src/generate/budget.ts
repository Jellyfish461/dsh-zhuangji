/**
 * F1-05：按用途做粗略预算分配。
 *
 * 这里产出的是“计划预算/搜索目标”，不是市场价格，也不是最终报价。
 * 真实候选和售价必须由 DSH web_search/web_fetch 返回后，再交给后续成本收敛。
 */

import type { Cents, CoreCategory, Requirement, Usage } from "../model/index.ts";
import { BALANCE_POLICY, USAGE_BUDGET_POLICY } from "./policy.ts";

const CORE_CATEGORIES: readonly CoreCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];

type ShareProfile = (typeof USAGE_BUDGET_POLICY.shares)[Usage];

export const GENERATION_BUDGET_POLICY_VERSION = USAGE_BUDGET_POLICY.meta.version;

export interface CategoryBudgetAllocation {
  category: CoreCategory;
  /** 建议的搜索金额中心值（分）。 */
  plannedCents: Cents;
  /** 搜索/候选筛选区间下限（分）。 */
  minCents: Cents;
  /** 搜索/候选筛选区间上限（分）。 */
  maxCents: Cents;
}

export interface BudgetAllocation {
  status: "feasible" | "infeasible";
  /** 由用途权重与预算弹性计算的计划预算（分）。 */
  planningBudgetCents: Cents;
  /** 粗略最低规划预算；不是从联网候选得到的最低成交预算。 */
  minimumPlanningBudgetCents: Cents;
  /** 先搜 CPU/GPU，再围绕锚件搜其余件。 */
  anchorOrder: ["cpu", "gpu"] | ["gpu", "cpu"];
  allocations: CategoryBudgetAllocation[];
  basis: "estimated";
  policyVersion: string;
  notes: string[];
}

function weightedProfile(requirement: Requirement): ShareProfile {
  const total: ShareProfile = {
    cpu: 0,
    motherboard: 0,
    gpu: 0,
    memory: 0,
    storage: 0,
    psu: 0,
    cooler: 0,
    case: 0,
  };
  for (const [usage, weight] of Object.entries(requirement.usageWeights) as Array<
    [Usage, number]
  >) {
    const profile = USAGE_BUDGET_POLICY.shares[usage];
    for (const category of CORE_CATEGORIES) total[category] += profile[category] * weight;
  }
  return total;
}

function weightedMinimum(requirement: Requirement): Cents {
  let estimate = 0;
  for (const [usage, weight] of Object.entries(requirement.usageWeights) as Array<
    [Usage, number]
  >) {
    estimate += USAGE_BUDGET_POLICY.minimumCents[usage] * weight;
  }
  return Math.round(estimate / 10000) * 10000;
}

/**
 * 按用途权重分配计划预算。
 *
 * 区间采用中心值 ±15%；各分区合计允许低/高于整机预算，用于后续组合搜索，
 * 但最终方案仍必须服从预算收敛。输出永远标记 `estimated`。
 */
export function allocateBudget(requirement: Requirement): BudgetAllocation {
  const planningBudgetCents = Math.round(
    requirement.budgetCents * USAGE_BUDGET_POLICY.flexMultiplier[requirement.budgetFlexibility],
  );
  const minimumPlanningBudgetCents = weightedMinimum(requirement);
  const profile = weightedProfile(requirement);
  const anchorOrder: BudgetAllocation["anchorOrder"] =
    BALANCE_POLICY.anchorRule === "planned-share-desc" && profile.gpu > profile.cpu
      ? ["gpu", "cpu"]
      : ["cpu", "gpu"];
  const notes = [
    "本结果只是预算分配与搜索目标，不是实际售价；实际价格以 DSH 联网返回为准。",
    "先确定 CPU/GPU 锚件，再围绕锚件选择兼容的其余件。",
  ];
  if (
    requirement.budgetFlexibility === "flexible10" ||
    requirement.budgetFlexibility === "flexible20"
  ) {
    notes.push("计划预算已按用户允许的预算弹性放宽；最终仍需逐项展示实际来源价。");
  } else if (requirement.budgetFlexibility === "unlimited") {
    notes.push("预算无上限仍以用户给定预算作为规划中心，不自动推荐更高价方案。");
  }
  if (planningBudgetCents < minimumPlanningBudgetCents) {
    return {
      status: "infeasible",
      planningBudgetCents,
      minimumPlanningBudgetCents,
      anchorOrder,
      allocations: [],
      basis: "estimated",
      policyVersion: GENERATION_BUDGET_POLICY_VERSION,
      notes: [...notes, "当前预算低于粗略最低规划预算；最低预算只是规划估计，仍需联网候选确认。"],
    };
  }

  const allocations = CORE_CATEGORIES.map((category) => {
    const plannedCents = Math.round((planningBudgetCents * profile[category]) / 100);
    return {
      category,
      plannedCents,
      minCents: Math.round(plannedCents * 0.85),
      maxCents: Math.round(plannedCents * 1.15),
    };
  });
  return {
    status: "feasible",
    planningBudgetCents,
    minimumPlanningBudgetCents,
    anchorOrder,
    allocations,
    basis: "estimated",
    policyVersion: GENERATION_BUDGET_POLICY_VERSION,
    notes,
  };
}
