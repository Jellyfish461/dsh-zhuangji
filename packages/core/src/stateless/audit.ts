import type {
  AuditToolOutput,
  ResolvedItemData,
  StatelessGap,
  ToolConclusion,
} from "../model/index.ts";
import { auditBuild } from "../report/audit.ts";
import { RULES_VERSION } from "../rules/derived/index.ts";
import {
  DEFAULT_ASSUMPTIONS,
  DEFAULT_BASIS,
  auditCoverageGaps,
  computeBudget,
  dedupeGaps,
  incompleteObservationGaps,
  makeReportContext,
  missingPriceGaps,
  normalizeRequirementForTool,
  prepareStatelessBuild,
  preparedToLegacyBuild,
  type PreparedBuild,
  type StatelessContextOptions,
} from "./internal.ts";
import { requirementInputIssues } from "./requirement.ts";

export interface AuditStatelessInput {
  build: unknown;
  requirement?: unknown;
}

function resolvedItems(prepared: PreparedBuild): ResolvedItemData[] {
  return prepared.items.map((entry) => ({
    index: entry.index,
    category: entry.input.category,
    quantity: entry.input.quantity,
    rawText: entry.input.rawText,
    brand: entry.input.brand,
    model: entry.input.model,
    specs: entry.resolvedSpecs,
    offers: entry.input.offers,
    priceCents: entry.effectivePriceCents,
    priceBasis: entry.priceBasis,
    bundleId: entry.input.bundleId,
  }));
}

function conclusionFor(
  hardCount: number,
  gaps: readonly StatelessGap[],
  unverifiedCount: number,
  budget: AuditToolOutput["data"]["budget"],
  valid: boolean,
): ToolConclusion {
  if (!valid) {
    return {
      verdict: "输入校验未通过，体检未完整执行。",
      keyPoints: ["请先修正 inputErrors 中列出的字段和类型问题。"],
      risks: ["未通过校验的输入不会被当作已确认结果。"],
      nextActions: ["修正输入后重新调用 zhuangji_audit。"],
      budget,
    };
  }
  const hasHard = hardCount > 0;
  const verdict = hasHard
    ? `发现 ${hardCount} 处已确认硬伤（装不上/点不亮），必须先修改配置。`
    : gaps.length === 0 && unverifiedCount === 0
      ? "未发现硬伤、隐患或数据缺口。"
      : `未发现已确认硬伤，但仍有 ${gaps.length} 项缺口、${unverifiedCount} 项来源未完整核实，不能视为整机无误。`;
  const keyPoints: string[] = [];
  if (hasHard) keyPoints.push(`${hardCount} 处硬伤需要先处理。`);
  if (budget.budgetStatus === "over") keyPoints.push("已知价格合计超过硬预算。");
  if (budget.budgetStatus === "tight") keyPoints.push("已知价格合计落在预算弹性区间内。");
  if (!budget.totalIsComplete) keyPoints.push("价格未收齐，预算状态不能确定。");
  if (gaps.length > 0) keyPoints.push(`有 ${gaps.length} 项缺口导致部分规则跳过或无法核实。`);
  const risks = gaps.slice(0, 5).map((gap) => gap.description);
  const nextActions: string[] = [];
  if (hasHard) nextActions.push("按违规明细更换或核实不兼容配件后重新体检。");
  if (!budget.totalIsComplete) nextActions.push("通过宿主工具或用户补充缺失价格后重新调用。");
  if (gaps.length > 0) nextActions.push("按 gaps 指向补查规格、来源引用或套装关系后再次调用。");
  if (nextActions.length === 0) nextActions.push("结果可继续交给比较或生成工具。");
  return { verdict, keyPoints, risks, nextActions, budget };
}

export function auditStatelessBuild(
  input: AuditStatelessInput,
  options: StatelessContextOptions,
): AuditToolOutput {
  const prepared = prepareStatelessBuild(input.build, "build");
  const requirementIssues = requirementInputIssues(input.requirement);
  const normalizedRequirement = normalizeRequirementForTool(input.requirement);
  const legacy = preparedToLegacyBuild(
    prepared,
    options.now,
    normalizedRequirement.requirement,
    "stateless-build",
  );
  const report = auditBuild(
    legacy,
    makeReportContext(normalizedRequirement.requirement, prepared.observations, options),
  );
  const budget = computeBudget(
    prepared.price,
    normalizedRequirement.requirement,
    input.requirement,
  );
  const gaps = dedupeGaps([
    ...prepared.gaps,
    ...missingPriceGaps(prepared),
    ...incompleteObservationGaps(prepared.unverified),
    ...auditCoverageGaps(report.projection.evidence.gaps),
  ]);
  const violations = report.projection.data.violations;
  const ruleRefs = [...new Set(violations.map((violation) => violation.ruleId))];
  const inputErrors = [...prepared.issues, ...requirementIssues];
  const valid = inputErrors.length === 0;
  const conclusion = conclusionFor(
    report.violationGroups.hard.length,
    gaps,
    prepared.unverified.length,
    budget,
    valid,
  );
  return {
    ok: valid,
    status: valid ? "ok" : "invalid",
    conclusion,
    data: {
      build: prepared.input,
      items: resolvedItems(prepared),
      price: prepared.price,
      budget,
      violations,
      violationGroups: report.violationGroups,
      ruleRefs,
    },
    evidence: {
      contractVersion: "3.0.0",
      generatedAt: options.now,
      rulesVersion: RULES_VERSION,
      ruleRefs,
      gaps,
      unverified: prepared.unverified,
      inputIssues: inputErrors,
      assumptions: [...DEFAULT_ASSUMPTIONS, ...normalizedRequirement.requirementAssumptions],
      basis: [...DEFAULT_BASIS, "不随包型号库；只检查调用方提供的观察与规则。"],
    },
    gaps,
    inputErrors,
  };
}
