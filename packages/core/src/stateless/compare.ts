import type {
  AuditReport,
  BudgetSummary,
  ComparisonReport,
  CompareSideAudit,
  CompareToolOutput,
  ComparisonStatelessGap,
  CoverageGap,
  InputIssue,
  ResolvedItemData,
  StatelessGap,
  ToolConclusion,
  UnverifiedObservation,
} from "../model/index.ts";
import { analyzeComparison, type ComparisonAnalysis } from "../report/compare.ts";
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

export interface CompareStatelessInput {
  buildA: unknown;
  buildB: unknown;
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

function ruleRefsOf(audit: AuditReport): string[] {
  return [
    ...new Set(
      audit.projection.data.violations.map((violation) => violation.ruleId),
    ),
  ];
}

function sideGaps(
  prepared: PreparedBuild,
  auditGaps: readonly CoverageGap[],
  unverified: readonly UnverifiedObservation[],
): StatelessGap[] {
  return dedupeGaps([
    ...prepared.gaps,
    ...missingPriceGaps(prepared),
    ...incompleteObservationGaps(unverified),
    ...auditCoverageGaps(auditGaps),
  ]);
}

function dedupeComparisonGaps(
  gaps: readonly ComparisonStatelessGap[],
): ComparisonStatelessGap[] {
  const seen = new Set<string>();
  const out: ComparisonStatelessGap[] = [];
  for (const gap of gaps) {
    const key = `${gap.side}|${gap.kind}|${gap.description}|${gap.affectedItemIndexes.join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(gap);
  }
  return out;
}

function taggedUnverified(
  unverified: readonly UnverifiedObservation[],
  side: "A" | "B",
): UnverifiedObservation[] {
  return unverified.map((entry) => ({ ...entry, side }));
}

function sideAudit(
  prepared: PreparedBuild,
  budget: BudgetSummary,
  audit: AuditReport,
  gaps: readonly StatelessGap[],
  unverified: readonly UnverifiedObservation[],
): CompareSideAudit {
  const violations = audit.projection.data.violations;
  return {
    violations,
    violationGroups: audit.violationGroups,
    price: prepared.price,
    budget,
    ruleRefs: ruleRefsOf(audit),
    gaps: [...gaps],
    unverified: [...unverified],
  };
}

function compareConclusion(
  valid: boolean,
  analysis: ComparisonAnalysis,
  normalization: ComparisonReport["normalization"],
  budgetA: BudgetSummary,
  budgetB: BudgetSummary,
  gaps: readonly ComparisonStatelessGap[],
): ToolConclusion {
  if (!valid) {
    return {
      verdict: "至少一侧输入校验未通过，比较未完整执行。",
      keyPoints: ["请先修正 inputErrors 中列出的字段、金额或套装关系。"],
      risks: ["未通过校验的输入不会被当作已确认结论。"],
      nextActions: ["修正输入后重新调用 zhuangji_compare。"],
      budget: null,
    };
  }

  const report = analysis.report;
  if (!report.normalization.comparable) {
    const blocked = report.normalization.blockedBy ?? [];
    return {
      verdict: "两份配置的包含范围不一致，不能直接给出整机比较结论。",
      keyPoints: blocked,
      risks: gaps.slice(0, 5).map((gap) => gap.description),
      nextActions: [
        "把两份配置对齐到相同包含范围后重新比较。",
        ...(gaps.length > 0
          ? ["按 gaps 和 unverified 补查规格、价格与来源后重新调用。"]
          : []),
      ],
      budget: null,
    };
  }

  const branches = report.recommendation.branches;
  const branchLines = branches.map(
    (branch) => `${branch.condition}：${branch.reason}`,
  );
  const keyPoints = [
    ...branchLines,
    `A 预算状态：${budgetA.budgetStatus}；B 预算状态：${budgetB.budgetStatus}。`,
    ...normalization.adjustments
      .filter(
        (line) =>
          line.includes("价格") ||
          line.includes("税费") ||
          line.includes("运费"),
      )
      .slice(0, 4),
  ];
  const verdict = report.recommendation.hasClearWinner
    ? `按当前条件，${branches[0]?.choice ?? "neither"} 更合适；结论仍受 gaps 与 unverified 限制。`
    : "现有数据只能给出条件化建议，不能判定唯一赢家。";
  const risks = gaps.slice(0, 5).map((gap) => gap.description);
  if (!report.recommendation.hasClearWinner) {
    for (const branch of branches) {
      if (branch.choice === "neither" && !risks.includes(branch.reason)) {
        risks.push(branch.reason);
      }
    }
  }
  const nextActions: string[] = [];
  if (gaps.length > 0) {
    nextActions.push("按 gaps 指向补查规格、价格和来源，再次调用比较工具。");
  }
  if (!report.recommendation.hasClearWinner) {
    nextActions.push("根据条件分支选择关注场景，或补充用途权重后重新比较。");
  }
  if (nextActions.length === 0) {
    nextActions.push("可把更合适的一套交给 zhuangji_audit 做购买前复检。");
  }
  return {
    verdict,
    keyPoints,
    risks: risks.slice(0, 6),
    nextActions,
    budget: null,
  };
}

function priceSourceAdjustments(
  prepared: PreparedBuild,
  side: "A" | "B",
): string[] {
  const hasPricedItem = prepared.items.some(
    (entry) => entry.effectivePriceCents !== null,
  );
  if (!hasPricedItem) return [];
  if (!prepared.unverified.some((entry) => entry.field === "priceCents")) {
    return [];
  }
  return [
    `${side} 侧价格来源未完整核实：总价不可直接比较；规格与兼容性仍可比较。`,
  ];
}

export function compareStatelessBuilds(
  input: CompareStatelessInput,
  options: StatelessContextOptions,
): CompareToolOutput {
  const preparedA = prepareStatelessBuild(input.buildA, "buildA");
  const preparedB = prepareStatelessBuild(input.buildB, "buildB");
  const requirementInput = requirementInputIssues(input.requirement);
  const normalizedRequirement = normalizeRequirementForTool(input.requirement);

  const legacyA = preparedToLegacyBuild(
    preparedA,
    options.now,
    normalizedRequirement.requirement,
    "buildA",
  );
  const legacyB = preparedToLegacyBuild(
    preparedB,
    options.now,
    normalizedRequirement.requirement,
    "buildB",
  );
  const ctxA = makeReportContext(
    normalizedRequirement.requirement,
    preparedA.observations,
    options,
  );
  const ctxB = makeReportContext(
    normalizedRequirement.requirement,
    preparedB.observations,
    options,
  );
  const analysis = analyzeComparison(legacyA, legacyB, ctxA, ctxB);

  const unverifiedA = taggedUnverified(preparedA.unverified, "A");
  const unverifiedB = taggedUnverified(preparedB.unverified, "B");
  const gapsA = sideGaps(
    preparedA,
    analysis.audits.a.projection.evidence.gaps,
    unverifiedA,
  );
  const gapsB = sideGaps(
    preparedB,
    analysis.audits.b.projection.evidence.gaps,
    unverifiedB,
  );
  const comparisonGaps = dedupeComparisonGaps([
    ...gapsA.map((gap) => ({ ...gap, side: "A" as const })),
    ...gapsB.map((gap) => ({ ...gap, side: "B" as const })),
  ]);

  const budgetA = computeBudget(
    preparedA.price,
    normalizedRequirement.requirement,
    input.requirement,
  );
  const budgetB = computeBudget(
    preparedB.price,
    normalizedRequirement.requirement,
    input.requirement,
  );
  const inputErrors: InputIssue[] = [
    ...preparedA.issues,
    ...preparedB.issues,
    ...requirementInput,
  ];
  const valid = inputErrors.length === 0;
  const ruleRefsA = ruleRefsOf(analysis.audits.a);
  const ruleRefsB = ruleRefsOf(analysis.audits.b);
  const extraPriceAdjustments = [
    ...priceSourceAdjustments(preparedA, "A"),
    ...priceSourceAdjustments(preparedB, "B"),
  ];
  const normalization =
    extraPriceAdjustments.length === 0
      ? analysis.report.normalization
      : {
          ...analysis.report.normalization,
          adjustments: [
            ...analysis.report.normalization.adjustments,
            ...extraPriceAdjustments,
          ],
        };

  return {
    ok: valid,
    status: valid ? "ok" : "invalid",
    conclusion: compareConclusion(
      valid,
      analysis,
      normalization,
      budgetA,
      budgetB,
      comparisonGaps,
    ),
    data: {
      buildA: preparedA.input,
      buildB: preparedB.input,
      itemsA: resolvedItems(preparedA),
      itemsB: resolvedItems(preparedB),
      comparison: {
        normalized: {
          a: preparedA.input,
          b: preparedB.input,
        },
        normalization,
        diffs: analysis.report.diffs,
        recommendation: analysis.report.recommendation,
        upgradePath: analysis.report.upgradePath,
      },
      auditA: sideAudit(
        preparedA,
        budgetA,
        analysis.audits.a,
        gapsA,
        preparedA.unverified,
      ),
      auditB: sideAudit(
        preparedB,
        budgetB,
        analysis.audits.b,
        gapsB,
        preparedB.unverified,
      ),
      requirement: normalizedRequirement.requirement,
      requirementIssues: normalizedRequirement.requirementIssues,
      requirementAssumptions: normalizedRequirement.requirementAssumptions,
    },
    evidence: {
      contractVersion: "3.0.0",
      generatedAt: options.now,
      rulesVersion: RULES_VERSION,
      ruleRefs: [...new Set([...ruleRefsA, ...ruleRefsB])],
      gaps: comparisonGaps,
      unverified: [...unverifiedA, ...unverifiedB],
      inputIssues: inputErrors,
      assumptions: [
        ...DEFAULT_ASSUMPTIONS,
        ...normalizedRequirement.requirementAssumptions,
      ],
      basis: [
        ...DEFAULT_BASIS,
        "A/B 两份配置使用彼此隔离的规格观察和审计上下文。",
        "未核实差异保持 unknown，不按平手处理。",
      ],
      ruleRefsA,
      ruleRefsB,
    },
    gaps: comparisonGaps,
    inputErrors,
  };
}
