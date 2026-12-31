/**
 * F1-06：校验 DSH 联网返回的 CPU/GPU 候选，并生成确定性的锚件组合。
 *
 * 不维护 SKU 商品库：输入就是本次搜索得到的候选与报价证据。这里只做：
 *  - 价格/来源/关键规格校验（非法候选带原因返回）；
 *  - 按用途和分辨率得到估算最低规格；
 *  - 在预算分配区间内选最多 3 个 CPU × 3 个 GPU，共最多 9 组锚件。
 */

import type { CoreCategory, Requirement, Usage } from "../model/index.ts";
import { NUMERIC_RANGES } from "../catalog/spec-observations.ts";
import { allocateBudget, type BudgetAllocation } from "./budget.ts";
import {
  validateReferencePrice,
  type ReferencePriceInput,
  type ValidatedReferencePrice,
} from "./reference.ts";
import { TARGET_PERF_POLICY } from "./policy.ts";

export interface GenerationCandidateInput {
  category: "cpu" | "gpu";
  brand: string;
  model: string;
  rawText: string;
  partId?: string | null;
  priceCents: number | null;
  declared?: Record<string, unknown>;
  /** 候选的套装标识；同组套装价格只计一次。 */
  bundleId?: string | null;
  /** 调用方候选下标，便于把验证结果投影回原始观察。 */
  originIndex?: number | null;
  /** 轻量观察或旧采集路径的价格参考；只参与路线规划。 */
  reference?: ReferencePriceInput | null;
}

export interface ValidatedAnchorCandidate {
  category: "cpu" | "gpu";
  brand: string;
  model: string;
  rawText: string;
  partId: string | null;
  priceCents: number;
  declared: Record<string, unknown>;
  bundleId: string | null;
  originIndex: number | null;
  reference: ValidatedReferencePrice;
}

export interface RejectedAnchorCandidate {
  candidate: GenerationCandidateInput;
  reason: string;
}

export interface AnchorTarget {
  dominantUsage: Usage;
  minCores: number;
  minThreads: number;
  minVramGb: number;
  basis: "estimated";
}

export interface AnchorCombination {
  cpu: ValidatedAnchorCandidate;
  gpu: ValidatedAnchorCandidate;
  combinedPriceCents: number;
  budgetDistanceCents: number;
}

export interface AnchorSelection {
  status: "ok" | "insufficient";
  target: AnchorTarget;
  allocation: BudgetAllocation;
  candidates: {
    cpu: ValidatedAnchorCandidate[];
    gpu: ValidatedAnchorCandidate[];
  };
  combinations: AnchorCombination[];
  rejected: RejectedAnchorCandidate[];
  minimumCombinedPriceCents: number | null;
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reject(
  rejected: RejectedAnchorCandidate[],
  candidate: GenerationCandidateInput,
  reason: string,
): void {
  rejected.push({ candidate, reason });
}

function targetFor(requirement: Requirement): AnchorTarget {
  const weights = Object.entries(requirement.usageWeights) as Array<[Usage, number]>;
  const dominantUsage = [...weights].sort(
    ([leftUsage, leftWeight], [rightUsage, rightWeight]) =>
      rightWeight - leftWeight || leftUsage.localeCompare(rightUsage),
  )[0]?.[0];
  if (dominantUsage === undefined) {
    throw new Error("allocateBudget 需要至少一个有效用途权重");
  }
  const minCores = Math.ceil(
    weights.reduce(
      (sum, [usage, weight]) => sum + TARGET_PERF_POLICY.cpuMinimum[usage].cores * weight,
      0,
    ),
  );
  const minThreads = Math.ceil(
    weights.reduce(
      (sum, [usage, weight]) => sum + TARGET_PERF_POLICY.cpuMinimum[usage].threads * weight,
      0,
    ),
  );
  const vram = TARGET_PERF_POLICY.gpuMinimumVramGb[dominantUsage];
  const minVramGb =
    requirement.targetResolution === "unspecified"
      ? vram.fallback
      : vram[requirement.targetResolution];
  return { dominantUsage, minCores, minThreads, minVramGb, basis: "estimated" };
}

function requiredNumber(
  declared: Record<string, unknown>,
  field: string,
  candidate: GenerationCandidateInput,
  rejected: RejectedAnchorCandidate[],
): number | null {
  const value = declared[field];
  const range = NUMERIC_RANGES[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    reject(rejected, candidate, `declared.${field} 必须是数字（不要带单位）`);
    return null;
  }
  if (range && (value < range[0] || value > range[1])) {
    reject(
      rejected,
      candidate,
      `declared.${field} 的值 ${value} 超出合理范围 ${range[0]}–${range[1]}`,
    );
    return null;
  }
  return value;
}

function requiredString(
  declared: Record<string, unknown>,
  field: string,
  candidate: GenerationCandidateInput,
  rejected: RejectedAnchorCandidate[],
): string | null {
  const value = declared[field];
  if (typeof value !== "string" || value.trim() === "") {
    reject(rejected, candidate, `declared.${field} 必须是非空字符串`);
    return null;
  }
  return value;
}

function validateOffer(
  candidate: GenerationCandidateInput,
  rejected: RejectedAnchorCandidate[],
  now: string,
): ValidatedReferencePrice | null {
  const validation = validateReferencePrice(candidate.reference, now);
  if (validation.price === null) {
    reject(rejected, candidate, validation.reason ?? "参考价观察无效");
    return null;
  }
  return validation.price;
}

function validateCandidate(
  candidate: GenerationCandidateInput,
  target: AnchorTarget,
  rejected: RejectedAnchorCandidate[],
  now: string,
): ValidatedAnchorCandidate | null {
  if (candidate.category !== "cpu" && candidate.category !== "gpu") {
    reject(rejected, candidate, "category 只能是 cpu 或 gpu");
    return null;
  }
  if (typeof candidate.rawText !== "string" || candidate.rawText.trim() === "") {
    reject(rejected, candidate, "rawText 必须保留候选的完整原文");
    return null;
  }
  if (typeof candidate.brand !== "string" || candidate.brand.trim() === "") {
    reject(rejected, candidate, "brand 必须是明确品牌名");
    return null;
  }
  if (typeof candidate.model !== "string" || candidate.model.trim() === "") {
    reject(rejected, candidate, "model 必须是明确商品型号");
    return null;
  }
  const reference = validateOffer(candidate, rejected, now);
  if (reference === null) return null;
  if (!isRecord(candidate.declared)) {
    reject(rejected, candidate, "declared 必须包含联网核实的关键规格");
    return null;
  }

  if (candidate.category === "cpu") {
    const socket = requiredString(candidate.declared, "socket", candidate, rejected);
    const cores = requiredNumber(candidate.declared, "cores", candidate, rejected);
    const threads = requiredNumber(candidate.declared, "threads", candidate, rejected);
    const tdpW = requiredNumber(candidate.declared, "tdpW", candidate, rejected);
    if (socket === null || cores === null || threads === null || tdpW === null) return null;
    if (cores < target.minCores || threads < target.minThreads) {
      reject(
        rejected,
        candidate,
        `CPU 低于估算目标：至少 ${target.minCores} 核 / ${target.minThreads} 线程`,
      );
      return null;
    }
  } else {
    const chipset = requiredString(candidate.declared, "chipset", candidate, rejected);
    const vramGb = requiredNumber(candidate.declared, "vramGb", candidate, rejected);
    const lengthMm = requiredNumber(candidate.declared, "lengthMm", candidate, rejected);
    const tdpW = requiredNumber(candidate.declared, "tdpW", candidate, rejected);
    const connectors = candidate.declared.powerConnectors;
    if (
      chipset === null ||
      vramGb === null ||
      lengthMm === null ||
      tdpW === null ||
      !Array.isArray(connectors) ||
      !connectors.every((value) => typeof value === "string")
    ) {
      if (!Array.isArray(connectors) || !connectors.every((value) => typeof value === "string")) {
        reject(rejected, candidate, "declared.powerConnectors 必须是 string[]");
      }
      return null;
    }
    if (vramGb < target.minVramGb) {
      reject(rejected, candidate, `GPU 显存低于目标分辨率/用途估算下限 ${target.minVramGb}GB`);
      return null;
    }
  }

  return {
    category: candidate.category,
    brand: candidate.brand.trim(),
    model: candidate.model.trim(),
    rawText: candidate.rawText,
    partId: candidate.partId ?? null,
    priceCents: reference.cents,
    declared: candidate.declared,
    bundleId:
      typeof candidate.bundleId === "string" && candidate.bundleId.trim() !== ""
        ? candidate.bundleId.trim()
        : null,
    originIndex:
      typeof candidate.originIndex === "number" && Number.isInteger(candidate.originIndex)
        ? candidate.originIndex
        : null,
    reference,
  };
}

function categoryLimit(allocation: BudgetAllocation, category: CoreCategory): number {
  return allocation.allocations.find((item) => item.category === category)?.maxCents ?? 0;
}

function candidateSortValue(candidate: ValidatedAnchorCandidate, plannedCents: number): number {
  return Math.abs(candidate.priceCents - plannedCents);
}

export function sumCandidatePrices(
  candidates: ReadonlyArray<{
    priceCents: number;
    bundleId: string | null;
  }>,
): number {
  let total = 0;
  const countedBundles = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.bundleId !== null) {
      if (countedBundles.has(candidate.bundleId)) continue;
      countedBundles.add(candidate.bundleId);
    }
    total += candidate.priceCents;
  }
  return total;
}

export function selectAnchorCombinations(
  requirement: Requirement,
  inputs: readonly GenerationCandidateInput[],
  now = new Date().toISOString(),
): AnchorSelection {
  const target = targetFor(requirement);
  const allocation = allocateBudget(requirement);
  const rejected: RejectedAnchorCandidate[] = [];
  if (allocation.status === "infeasible") {
    return {
      status: "insufficient",
      target,
      allocation,
      candidates: { cpu: [], gpu: [] },
      combinations: [],
      rejected,
      minimumCombinedPriceCents: null,
      notes: ["预算低于最低规划预算，未进入 CPU/GPU 锚件搜索。"],
    };
  }

  const cpuLimit = categoryLimit(allocation, "cpu");
  const gpuLimit = categoryLimit(allocation, "gpu");
  const validated = inputs.flatMap((candidate) => {
    const accepted = validateCandidate(candidate, target, rejected, now);
    if (accepted === null) return [];
    const limit = accepted.category === "cpu" ? cpuLimit : gpuLimit;
    if (accepted.bundleId === null && accepted.priceCents > limit) {
      reject(
        rejected,
        candidate,
        `${accepted.category.toUpperCase()} 参考价超过该品类计划上限 ${limit} 分`,
      );
      return [];
    }
    return [accepted];
  });
  const cpuPlan = allocation.allocations.find((item) => item.category === "cpu")?.plannedCents ?? 0;
  const gpuPlan = allocation.allocations.find((item) => item.category === "gpu")?.plannedCents ?? 0;

  const cpus = validated
    .filter((candidate) => candidate.category === "cpu")
    .sort(
      (left, right) =>
        candidateSortValue(left, cpuPlan) - candidateSortValue(right, cpuPlan) ||
        Number(right.declared.cores ?? 0) - Number(left.declared.cores ?? 0) ||
        left.priceCents - right.priceCents ||
        left.rawText.localeCompare(right.rawText),
    )
    .slice(0, 3);
  const gpus = validated
    .filter((candidate) => candidate.category === "gpu")
    .sort(
      (left, right) =>
        candidateSortValue(left, gpuPlan) - candidateSortValue(right, gpuPlan) ||
        Number(right.declared.vramGb ?? 0) - Number(left.declared.vramGb ?? 0) ||
        left.priceCents - right.priceCents ||
        left.rawText.localeCompare(right.rawText),
    )
    .slice(0, 3);

  const plannedCombined = cpuPlan + gpuPlan;
  const combinations = cpus
    .flatMap((cpu) =>
      gpus.map((gpu) => {
        const combinedPriceCents = sumCandidatePrices([cpu, gpu]);
        return {
          cpu,
          gpu,
          combinedPriceCents,
          budgetDistanceCents: Math.abs(combinedPriceCents - plannedCombined),
        };
      }),
    )
    .filter((combination) =>
      combination.cpu.bundleId !== null || combination.gpu.bundleId !== null
        ? combination.combinedPriceCents <= allocation.planningBudgetCents
        : combination.combinedPriceCents <= cpuLimit + gpuLimit,
    )
    .sort(
      (left, right) =>
        left.budgetDistanceCents - right.budgetDistanceCents ||
        left.combinedPriceCents - right.combinedPriceCents ||
        left.cpu.rawText.localeCompare(right.cpu.rawText) ||
        left.gpu.rawText.localeCompare(right.gpu.rawText),
    )
    .slice(0, 9);

  const notes = [
    "CPU/GPU 最低规格与预算适配为 estimated 策略，不是跑分排名。",
    "组合只代表进入下一步兼容性搜索的锚件，尚未证明整机可买。",
    "路线参考价只来自调用方传入的观察，不写入最终成交价。",
  ];
  return {
    status: combinations.length > 0 ? "ok" : "insufficient",
    target,
    allocation,
    candidates: { cpu: cpus, gpu: gpus },
    combinations,
    rejected,
    minimumCombinedPriceCents:
      combinations.length === 0
        ? null
        : Math.min(...combinations.map((combination) => combination.combinedPriceCents)),
    notes,
  };
}
