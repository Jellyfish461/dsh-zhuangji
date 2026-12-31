/** F1-10：把联网候选、兼容组合与预算收敛结果投影为 1–3 档生成方案。 */

import type {
  Category,
  CoverageGap,
  GeneratedOption,
  GenerationResult,
  PlatformTable,
  Requirement,
  Rule,
  SpecObservationInput,
} from "../model/index.ts";
import {
  selectAnchorCombinations,
  type AnchorSelection,
  type GenerationCandidateInput,
} from "./anchors.ts";
import {
  composeBuildCandidates,
  type BuildCompositionResult,
  type ComponentCandidateInput,
  type ComposedBuildCandidate,
} from "./components.ts";
import { convergeBuildBudget, type BudgetConvergenceResult } from "./convergence.ts";

function numberValue(candidate: { declared: Record<string, unknown> }, field: string): number {
  return Number(candidate.declared[field]);
}

function reasonForCategory(candidate: ComposedBuildCandidate, category: Category): string {
  const item = candidate.build.items.find((entry) => entry.category === category);
  if (!item) return "该品类未生成。";
  const specs = item.declared ?? {};
  switch (category) {
    case "cpu":
      return `满足用途的 ${String(specs.cores ?? "未获取")} 核 / ${String(
        specs.threads ?? "未获取",
      )} 线程目标，价格在计划区间内。`;
    case "gpu":
      return `显存 ${String(specs.vramGb ?? "未获取")}GB，满足目标分辨率估算，价格在计划区间内。`;
    case "motherboard":
      return `插槽 ${String(specs.socket ?? "未获取")}、内存 ${String(
        specs.memoryType ?? "未获取",
      )} 与 CPU 硬剪通过。`;
    case "memory":
      return `${String(specs.totalCapacityGb ?? "未获取")}GB ${String(
        specs.memoryType ?? "未获取",
      )} 内存，条数与主板插槽兼容。`;
    case "storage":
      return `${String(specs.capacityGb ?? "未获取")}GB ${String(
        specs.interface ?? "未获取",
      )} 存储，与主板接口硬剪通过。`;
    case "psu":
      return `${String(specs.wattageW ?? "未获取")}W 电源，功率与显卡供电接口硬剪通过。`;
    case "cooler":
      return `${String(specs.type ?? "未获取")} 散热器，扣具与机箱空间硬剪通过。`;
    case "case":
      return "机箱支持主板板型并容纳目标显卡与散热器。";
    default:
      return item.rawText;
  }
}

function toGeneratedOption(
  tier: GeneratedOption["tier"],
  candidate: ComposedBuildCandidate,
): GeneratedOption {
  return {
    tier,
    build: candidate.build,
    audit: candidate.audit,
    reasons: candidate.build.items.map((item) => ({
      category: item.category,
      reason: reasonForCategory(candidate, item.category),
    })),
  };
}

function uniqueGaps(options: readonly GeneratedOption[]): CoverageGap[] {
  const seen = new Set<string>();
  const gaps: CoverageGap[] = [];
  for (const option of options) {
    for (const gap of option.audit.projection.evidence.gaps) {
      const key = `${gap.kind}|${gap.description}|${gap.affectedItemIndexes.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      gaps.push(gap);
    }
  }
  return gaps;
}

function selectTierOptions(convergence: BudgetConvergenceResult): GeneratedOption[] {
  const eligible = convergence.options.filter(
    (candidate) => candidate.audit.violationGroups.hard.length === 0,
  );
  if (eligible.length === 0) return [];

  const selected: Array<{ tier: GeneratedOption["tier"]; candidate: ComposedBuildCandidate }> = [];
  const add = (
    tier: GeneratedOption["tier"],
    candidate: ComposedBuildCandidate | undefined,
  ): void => {
    if (!candidate) return;
    if (selected.some((entry) => entry.candidate.build.id === candidate.build.id)) return;
    selected.push({ tier, candidate });
  };

  add("balanced", eligible[0]);
  const gpuPreferred = [...eligible].sort(
    (left, right) =>
      numberValue(right.anchor.gpu, "vramGb") - numberValue(left.anchor.gpu, "vramGb") ||
      right.anchor.gpu.priceCents - left.anchor.gpu.priceCents ||
      left.build.id.localeCompare(right.build.id),
  )[0];
  add("gpu", gpuPreferred);
  const cpuPreferred = [...eligible].sort(
    (left, right) =>
      numberValue(right.anchor.cpu, "cores") - numberValue(left.anchor.cpu, "cores") ||
      numberValue(right.anchor.cpu, "threads") - numberValue(left.anchor.cpu, "threads") ||
      right.anchor.cpu.priceCents - left.anchor.cpu.priceCents ||
      left.build.id.localeCompare(right.build.id),
  )[0];
  add("cpu", cpuPreferred);

  return selected.map((entry) => toGeneratedOption(entry.tier, entry.candidate));
}

export interface GenerationPipelineInput {
  requirement: Requirement;
  cpuGpuCandidates: readonly GenerationCandidateInput[];
  componentCandidates: readonly ComponentCandidateInput[];
  rules?: Rule[];
  platformTable?: PlatformTable;
  specObservations?: readonly SpecObservationInput[];
  now?: string;
}

export interface GenerationAnalysis {
  result: GenerationResult;
  anchors: AnchorSelection;
  composition: BuildCompositionResult | null;
  convergence: BudgetConvergenceResult | null;
}

/** F1 主流程，同时保留中间依据供插件三层投影。 */
export function analyzeGeneration(input: GenerationPipelineInput): GenerationAnalysis {
  const now = input.now ?? "2026-10-21T12:00:00+08:00";
  const anchors = selectAnchorCombinations(input.requirement, input.cpuGpuCandidates, now);
  if (anchors.combinations.length === 0) {
    return {
      result: {
        status: "infeasible",
        options: [],
        minimumBudgetCents:
          anchors.allocation.status === "infeasible"
            ? anchors.allocation.minimumPlanningBudgetCents
            : null,
        gaps: [
          {
            kind: "insufficientEvidence",
            description: "没有价格与来源完整的 CPU/GPU 锚件组合，无法生成整机方案。",
            affectedItemIndexes: [],
            remediation:
              "由宿主工具或用户补充 CPU/GPU 候选、规格与来源信息后重试。",
          },
        ],
        requirement: input.requirement,
      },
      anchors,
      composition: null,
      convergence: null,
    };
  }
  const composition = composeBuildCandidates(
    input.requirement,
    anchors,
    input.componentCandidates,
    now,
    {
      ...(input.rules === undefined ? {} : { rules: input.rules }),
      ...(input.platformTable === undefined ? {} : { platformTable: input.platformTable }),
      ...(input.specObservations === undefined
        ? {}
        : { specObservations: input.specObservations }),
    },
  );
  const convergence = convergeBuildBudget(anchors, composition);
  if (convergence.status === "infeasible") {
    return {
      result: {
        status: "infeasible",
        options: [],
        minimumBudgetCents: convergence.minimumObservedPriceCents,
        gaps: [
          {
            kind: "insufficientEvidence",
            description:
              composition.missingCategories.length > 0
                ? `还缺少这些品类的候选：${composition.missingCategories.join(
                    "、",
                  )}；未生成完整配置。`
                : "没有价格完整且兼容的整机候选落在计划预算内；最低观察价已返回，不能编造更便宜方案。",
            affectedItemIndexes: [],
            remediation:
              composition.missingCategories.length > 0
                ? `继续补充 ${composition.missingCategories.join(
                  "、",
                )} 的型号、规格和来源价格，再调用 zhuangji_build。`
                : "提高预算、允许价格弹性，或补充搜索更低价且兼容的候选。",
          },
        ],
        requirement: input.requirement,
      },
      anchors,
      composition,
      convergence,
    };
  }
  const options = selectTierOptions(convergence);
  if (options.length === 0) {
    return {
      result: {
        status: "infeasible",
        options: [],
        minimumBudgetCents: convergence.minimumObservedPriceCents,
        gaps: [
          {
            kind: "insufficientEvidence",
            description: "候选存在已确认硬伤或不可核实项，未生成可购买方案。",
            affectedItemIndexes: [],
            remediation: "补充或修正候选规格后重新搜索与组合。",
          },
        ],
        requirement: input.requirement,
      },
      anchors,
      composition,
      convergence,
    };
  }
  return {
    result: {
      status: "feasible",
      options,
      minimumBudgetCents: convergence.minimumFeasiblePriceCents,
      gaps: uniqueGaps(options),
      requirement: input.requirement,
    },
    anchors,
    composition,
    convergence,
  };
}

/** 冻结返回类型只暴露最终结果；插件需要依据层时使用 `analyzeGeneration`。 */
export function generateBuildOptions(input: GenerationPipelineInput): GenerationResult {
  return analyzeGeneration(input).result;
}
