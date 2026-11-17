/**
 * F1-09：预算收敛。
 *
 * 只处理已经过兼容性剪枝、且价格来源完整的候选。目标区间为计划预算的 85%–100%；
 * 超出计划的候选全部显式列出，不修改价格、不填估算成交价。
 */

import type { Cents } from "../model/index.ts";
import type { AnchorSelection } from "./anchors.ts";
import type { BuildCompositionResult, ComposedBuildCandidate } from "./components.ts";

const TARGET_MIN_RATIO = 0.85;

export interface RejectedOverBudgetBuild {
  buildId: string;
  totalPriceCents: Cents;
  overBudgetCents: Cents;
}

export interface BudgetConvergenceResult {
  status: "feasible" | "underfilled" | "infeasible";
  planningBudgetCents: Cents;
  targetMinCents: Cents;
  targetMaxCents: Cents;
  options: ComposedBuildCandidate[];
  rejectedOverBudget: RejectedOverBudgetBuild[];
  minimumObservedPriceCents: Cents | null;
  minimumFeasiblePriceCents: Cents | null;
  notes: string[];
}

function candidateBudgetRank(
  candidate: ComposedBuildCandidate,
  targetMin: number,
  targetMax: number,
): number[] {
  const inTarget = candidate.totalPriceCents >= targetMin && candidate.totalPriceCents <= targetMax;
  return [
    inTarget ? 0 : 1,
    Math.abs(candidate.totalPriceCents - targetMax),
    candidate.anchor.combinedPriceCents,
    candidate.totalPriceCents,
    Number.parseInt(candidate.build.id.replace(/\D+/g, ""), 10) || 0,
  ];
}

function compareRanks(left: number[], right: number[]): number {
  for (let index = 0; index < left.length; index += 1) {
    const delta = left[index] - right[index];
    if (delta !== 0) return delta;
  }
  return 0;
}

export function convergeBuildBudget(
  anchors: AnchorSelection,
  composition: BuildCompositionResult,
): BudgetConvergenceResult {
  const planningBudgetCents = anchors.allocation.planningBudgetCents;
  const targetMaxCents = planningBudgetCents;
  const targetMinCents = Math.ceil(planningBudgetCents * TARGET_MIN_RATIO);
  const rejectedOverBudget = composition.candidates
    .filter((candidate) => candidate.totalPriceCents > targetMaxCents)
    .map((candidate) => ({
      buildId: candidate.build.id,
      totalPriceCents: candidate.totalPriceCents,
      overBudgetCents: candidate.totalPriceCents - targetMaxCents,
    }))
    .sort(
      (left, right) =>
        right.overBudgetCents - left.overBudgetCents || left.buildId.localeCompare(right.buildId),
    );
  const options = composition.candidates
    .filter((candidate) => candidate.totalPriceCents <= targetMaxCents)
    .sort(
      (left, right) =>
        compareRanks(
          candidateBudgetRank(left, targetMinCents, targetMaxCents),
          candidateBudgetRank(right, targetMinCents, targetMaxCents),
        ) || left.build.id.localeCompare(right.build.id),
    );
  const observedPrices = composition.candidates.map((candidate) => candidate.totalPriceCents);
  const minimumObservedPriceCents =
    observedPrices.length === 0 ? null : Math.min(...observedPrices);
  const minimumFeasiblePriceCents =
    options.length === 0
      ? null
      : Math.min(...options.map((candidate) => candidate.totalPriceCents));

  let status: BudgetConvergenceResult["status"];
  if (options.length === 0) status = "infeasible";
  else if (options.every((candidate) => candidate.totalPriceCents < targetMinCents))
    status = "underfilled";
  else status = "feasible";

  return {
    status,
    planningBudgetCents,
    targetMinCents,
    targetMaxCents,
    options,
    rejectedOverBudget,
    minimumObservedPriceCents,
    minimumFeasiblePriceCents,
    notes: [
      "预算收敛只使用联网候选中的实际价格，不修改、不估算成交价。",
      `目标区间为计划预算的 85%–100%（${targetMinCents}–${targetMaxCents} 分）。`,
      ...(status === "underfilled"
        ? ["所有可买候选都低于 85% 目标；没有用无依据的高价件强行填满预算。"]
        : []),
      ...(status === "infeasible"
        ? ["没有兼容候选落在计划预算内；最低观察价也已返回，不能编造更便宜方案。"]
        : []),
    ],
  };
}
