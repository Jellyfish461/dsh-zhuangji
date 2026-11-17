/**
 * zhuangji_compare 工具（F2-06）。
 *
 * 薄壳只负责：校验两份 Build、加载随包数据、组装 ReportContext、调用 core、
 * 把同一轮结果投影为结论/数据/依据三层。比较、推荐与升级路径均由 core 判定。
 */

import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  analyzeComparison,
  buildResearchTargets,
  derivedRules,
  formatCny,
  normalizeRequirement,
  parseCompactBuild,
  reconcileBuildTitles,
  validateBuildInput,
  validateDeclaredEvidence,
  type AuditReport,
  type ComparisonReport,
  type Requirement,
  type ReportContext,
} from "core";

import { getCatalog } from "../catalog-loader.ts";
import { getManualRules } from "../manual-rules-loader.ts";
import { getPlatformTableForContext } from "../platform-table-loader.ts";
import { PLUGIN_VERSION } from "../version.ts";
import { resolveSpecReceipts, verifyGenerationReceipt } from "../receipts.ts";

interface ComparisonValue {
  comparison: ComparisonReport;
  auditA: AuditReport;
  auditB: AuditReport;
  declaredEvidenceIssuesA?: Array<{ itemIndex: number; field: string; reason: string }>;
  declaredEvidenceIssuesB?: Array<{ itemIndex: number; field: string; reason: string }>;
  specReceiptIssuesA?: Array<{ receiptId: string; reason: string }>;
  specReceiptIssuesB?: Array<{ receiptId: string; reason: string }>;
  requirementIssues?: string[];
  requirementAssumptions?: string[];
  researchTargets?: Array<{
    category: string;
    targetRawText: string;
    missingFields: string[];
    query: string;
  }>;
  researchRequired?: boolean;
}

function choiceLabel(choice: "A" | "B" | "neither"): string {
  if (choice === "neither") return "两套都不选";
  return `选 ${choice}`;
}

function renderComparisonValue(value: unknown): string {
  const inputError = value as
    | { inputError?: string; inputErrors?: Array<{ line: number; message: string }> }
    | null;
  if (typeof inputError?.inputError === "string") {
    const details = (inputError.inputErrors ?? [])
      .map((error) => `  第 ${error.line} 行：${error.message}`)
      .join("\n");
    return `比较未执行：${inputError.inputError}${details ? `\n${details}` : ""}`;
  }
  const data = value as ComparisonValue | null;
  if (!data?.comparison || !data.auditA || !data.auditB) {
    return `比较返回异常：结果缺少 comparison/auditA/auditB，无法投影。原始值前 500 字：${JSON.stringify(value)?.slice(0, 500) ?? "(null)"}`;
  }

  const { comparison, auditA, auditB } = data;
  const lines: string[] = ["【结论】"];
  const evidenceGaps =
    auditA.projection.evidence.gaps.length + auditB.projection.evidence.gaps.length;
  const hasSpecDiffs = comparison.diffs.some((diff) => diff.category !== "other");
  if (!comparison.normalization.comparable) {
    lines.push(
      `两份配置不可直接比较：${comparison.normalization.blockedBy?.join("；") ?? "原因未获取"}`,
    );
  } else if (!hasSpecDiffs && evidenceGaps > 0) {
    lines.push(
      `证据不足：已有明细差异 0 项，两侧合计 ${evidenceGaps} 条覆盖缺口；` +
        "不能据此推荐或把未知写成持平。",
    );
  } else {
    lines.push("两份配置可按已核实字段逐项比较。");
  }
  if (comparison.recommendation.hasClearWinner) {
    lines.push("已形成明确推荐：");
  } else {
    lines.push("没有单一赢家，按下面条件选择：");
  }
  for (const branch of comparison.recommendation.branches) {
    lines.push(`  - ${branch.condition} → ${choiceLabel(branch.choice)}：${branch.reason}`);
  }

  lines.push("", "【数据】");
  if (comparison.diffs.length === 0) {
    lines.push("逐件差异：（无）");
  } else {
    lines.push(`逐件差异：共 ${comparison.diffs.length} 项`);
    for (const diff of comparison.diffs) {
      const favor =
        diff.favors === "A" || diff.favors === "B"
          ? `${diff.favors} 占优`
          : diff.favors === "tie"
            ? "持平"
            : "未核实";
      lines.push(`  - [${diff.category}] ${favor}（权重 ${diff.impactWeight}）：${diff.summary}`);
    }
  }

  lines.push("换件路径：");
  if (comparison.upgradePath.length === 0) {
    lines.push("  （无）");
  } else {
    for (const path of comparison.upgradePath) {
      const delta =
        path.costDeltaCents === null
          ? "直接差价未获取"
          : `直接差价 ${formatCny(path.costDeltaCents)}`;
      lines.push(`  - ${path.from} → ${path.to}；${delta}`);
      for (const dependent of path.dependentChanges) lines.push(`    · ${dependent}`);
      lines.push(`    注：${path.note}`);
    }
  }

  lines.push("", "【依据】");
  lines.push("可比性调整：");
  if (comparison.normalization.adjustments.length === 0) {
    lines.push("  （无）");
  } else {
    for (const adjustment of comparison.normalization.adjustments) {
      lines.push(`  - ${adjustment}`);
    }
  }

  for (const [label, audit] of [
    ["A", auditA],
    ["B", auditB],
  ] as const) {
    const evidence = audit.projection.evidence;
    const warnings = [...audit.violationGroups.risk, ...audit.violationGroups.shortcoming];
    lines.push(
      `${label} 审计：hard=${audit.violationGroups.hard.length}，warning=${warnings.length}，` +
        `规则=${evidence.ruleRefs.join("、") || "（无）"}，缺口=${evidence.gaps.length}`,
    );
    for (const warning of warnings) {
      lines.push(`  - [风险] ${warning.ruleId}：${warning.message}`);
      lines.push(`     ↳ ${warning.advice}`);
    }
    for (const gap of evidence.gaps) {
      lines.push(`  - [${gap.kind}] ${gap.description}`);
    }
  }
  for (const [label, issues] of [
    ["A", data.declaredEvidenceIssuesA ?? []],
    ["B", data.declaredEvidenceIssuesB ?? []],
  ] as const) {
    for (const issue of issues) {
      lines.push(
        `  - ${label} 第 ${issue.itemIndex + 1} 项 / ${issue.field}：${issue.reason}（已剔除）`,
      );
    }
  }
  if ((data.requirementIssues?.length ?? 0) > 0) {
    lines.push("需求输入问题（已降级为中性比较）：");
    for (const issue of data.requirementIssues ?? []) lines.push(`  - ${issue}`);
  }
  for (const assumption of data.requirementAssumptions ?? []) {
    lines.push(`  - 需求假设：${assumption}`);
  }
  if ((data.researchTargets?.length ?? 0) > 0) {
    lines.push("【自动核查任务】必须先联网补证，不能先向用户索要参数：");
    (data.researchTargets ?? []).forEach((target, index) => {
      lines.push(
        `  ${index + 1}. [${target.category}] ${target.targetRawText}`,
        `     缺口：${target.missingFields.join("、")}`,
        `     搜索：${target.query}`,
      );
    });
    lines.push(
      "  先调用 zhuangji_research_plan（会自动 web_search）；" +
        "再对返回的 S1/S2 内容页调用 zhuangji_verify_spec，取得回执后重新调用本工具。",
    );
  }
  for (const [label, issues] of [
    ["A", data.specReceiptIssuesA ?? []],
    ["B", data.specReceiptIssuesB ?? []],
  ] as const) {
    for (const issue of issues) {
      lines.push(`  - ${label} 规格回执 ${issue.receiptId}：${issue.reason}`);
    }
  }
  const version =
    `【比较版本】${PLUGIN_VERSION} · ` +
    "【参数来源】已校验归属的原文声明 + 规格回执（不随包型号库）";
  lines.push("", version);
  return lines.join("\n");
}

/** 工具工厂：dataRoot 用于读取两侧规格回执；F2 不读取或生成价格。 */
export function createCompareTool(dataRoot: string) {
  return defineTool({
    name: "zhuangji_compare",
    description:
      "比较两份已有装机配置：判断可比性、逐件差异、条件化推荐与升级连带项。" +
      "只使用传入的价格，不抓价格、不排名；未知规格不会写成持平。",
    parameters: {
      buildA: {
        type: "object",
        additionalProperties: true,
        description:
          "（可选）第一份完整 Build JSON；与 buildAText 二选一。优先用 buildAText。",
      },
      buildB: {
        type: "object",
        additionalProperties: true,
        description:
          "（可选）第二份完整 Build JSON；与 buildBText 二选一。优先用 buildBText。",
      },
      buildAText: {
        type: "string",
        description:
          "（推荐）第一份紧凑配置单，格式与 zhuangji_audit 的 itemsText 相同：" +
          "一行一件 `品类 | 原文 | 字段=值; 字段=值`。",
      },
      buildBText: {
        type: "string",
        description:
          "（推荐）第二份紧凑配置单，格式与 zhuangji_audit 的 itemsText 相同。",
      },
      specObservationReceiptIdsA: {
        type: "array",
        items: { type: "string" },
        description: "A 侧由 zhuangji_verify_spec 签发的规格回执 ID；不得混入 B 侧。",
      },
      specObservationReceiptIdsB: {
        type: "array",
        items: { type: "string" },
        description: "B 侧由 zhuangji_verify_spec 签发的规格回执 ID；不得混入 A 侧。",
      },
      requirement: {
        type: "object",
        additionalProperties: true,
        description:
          "（可选）完整 Requirement JSON。缺省时按中性用途权重比较；提供时用于排序和条件推荐。",
        properties: {
          budgetCents: { type: "number", required: true },
          budgetFlexibility: {
            type: "string",
            required: true,
            enum: ["hard", "flexible10", "flexible20", "unlimited"],
          },
          usageWeights: {
            type: "object",
            required: true,
            additionalProperties: true,
          },
          targetResolution: {
            type: "string",
            required: true,
            enum: ["1080p", "1440p", "4K", "unspecified"],
          },
          targetRefreshHz: {
            required: true,
            oneOf: [{ type: "number" }, { type: "null" }],
          },
          software: { type: "array", required: true, items: { type: "string" } },
          reuseCategories: {
            type: "array",
            required: true,
            items: {
              type: "string",
              enum: [
                "cpu",
                "motherboard",
                "gpu",
                "memory",
                "storage",
                "psu",
                "cooler",
                "case",
              ],
            },
          },
          upgradeIntent: {
            type: "string",
            required: true,
            enum: ["oneShot", "leaveHeadroom"],
          },
          timeWindow: {
            type: "string",
            required: true,
            enum: ["buyNow", "canWait", "urgent"],
          },
          constraints: {
            type: "object",
            required: true,
            additionalProperties: true,
          },
        },
      },
    },
    timeoutMs: 5_000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderComparisonValue(value) }],
    },
    execute: async (args) => {
      const catalog = await getCatalog();
      const platformTable = await getPlatformTableForContext();
      const manualRules = await getManualRules(platformTable);
      const now = new Date().toISOString();
      const resolveBuild = (
        label: string,
        full: unknown,
        text: unknown,
      ):
        | { ok: true; build: unknown }
        | { ok: false; error: string; errors?: Array<{ line: number; message: string }> } => {
        if (full !== undefined && full !== null) return { ok: true, build: full };
        if (typeof text !== "string" || text.trim() === "") {
          return { ok: false, error: `必须提供 ${label}` };
        }
        const parsed = parseCompactBuild(text, now);
        return parsed.ok
          ? { ok: true, build: parsed.build }
          : { ok: false, error: `${label} 解析失败`, errors: parsed.errors };
      };
      const resolvedA = resolveBuild("buildA/buildAText", args.buildA, args.buildAText);
      const resolvedB = resolveBuild("buildB/buildBText", args.buildB, args.buildBText);
      if (!resolvedA.ok) {
        return {
          inputError: resolvedA.error,
          ...(resolvedA.errors ? { inputErrors: resolvedA.errors } : {}),
        } as unknown as Record<string, JsonValue>;
      }
      if (!resolvedB.ok) {
        return {
          inputError: resolvedB.error,
          ...(resolvedB.errors ? { inputErrors: resolvedB.errors } : {}),
        } as unknown as Record<string, JsonValue>;
      }
      const normalizedRequirement = args.requirement
        ? normalizeRequirement(args.requirement)
        : null;
      const requirement: Requirement | null = normalizedRequirement?.requirement ?? null;
      const ctxA: ReportContext = {
        requirement,
        platformTable,
        now,
        catalog,
        rules: [...derivedRules, ...manualRules],
        evidence: [],
        pricing: [],
      };
      const ctxB: ReportContext = { ...ctxA };

      const normalizedInputA = validateBuildInput(resolvedA.build, catalog, now).build;
      const normalizedInputB = validateBuildInput(resolvedB.build, catalog, now).build;
      for (const [label, candidate] of [
        ["A", normalizedInputA],
        ["B", normalizedInputB],
      ] as const) {
        if (candidate.origin.kind !== "generated") continue;
        const receipt = await verifyGenerationReceipt(dataRoot, candidate, now);
        if (!receipt.ok) {
          return {
            inputError: `${label} 侧生成配置被拒绝`,
            inputErrors: [{ line: 0, message: receipt.reason ?? "generationReceipt 无效" }],
          } as unknown as Record<string, JsonValue>;
        }
      }
      const declaredA =
        normalizedInputA.origin.kind === "generated"
          ? { build: normalizedInputA, issues: [] }
          : validateDeclaredEvidence(normalizedInputA);
      const declaredB =
        normalizedInputB.origin.kind === "generated"
          ? { build: normalizedInputB, issues: [] }
          : validateDeclaredEvidence(normalizedInputB);
      const normalizedA = reconcileBuildTitles(declaredA.build, catalog).build;
      const normalizedB = reconcileBuildTitles(declaredB.build, catalog).build;
      const receiptsA = await resolveSpecReceipts(
        dataRoot,
        normalizedA,
        Array.isArray(args.specObservationReceiptIdsA)
          ? args.specObservationReceiptIdsA.filter(
              (value): value is string => typeof value === "string",
            )
          : undefined,
        now,
      );
      const receiptsB = await resolveSpecReceipts(
        dataRoot,
        normalizedB,
        Array.isArray(args.specObservationReceiptIdsB)
          ? args.specObservationReceiptIdsB.filter(
              (value): value is string => typeof value === "string",
            )
          : undefined,
        now,
      );
      ctxA.specObservations = receiptsA.observations;
      ctxB.specObservations = receiptsB.observations;
      const researchA = buildResearchTargets(normalizedA, receiptsA.observations);
      const researchB = buildResearchTargets(normalizedB, receiptsB.observations);
      const researchTargets = [
        ...new Map(
          [...researchA, ...researchB].map((target) => [
            `${target.category}:${target.targetRawText
              .normalize("NFKC")
              .toLowerCase()
              .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")}`,
            target,
          ]),
        ).values(),
      ];
      const analysis = analyzeComparison(normalizedA, normalizedB, ctxA, ctxB);

      return {
        comparison: analysis.report as unknown as JsonValue,
        auditA: analysis.audits.a as unknown as JsonValue,
        auditB: analysis.audits.b as unknown as JsonValue,
        declaredEvidenceIssuesA: declaredA.issues as unknown as JsonValue,
        declaredEvidenceIssuesB: declaredB.issues as unknown as JsonValue,
        specReceiptIssuesA: receiptsA.issues as unknown as JsonValue,
        specReceiptIssuesB: receiptsB.issues as unknown as JsonValue,
        requirementIssues: (normalizedRequirement?.issues ?? []) as unknown as JsonValue,
        requirementAssumptions: (normalizedRequirement?.assumptions ??
          []) as unknown as JsonValue,
        researchTargets: researchTargets as unknown as JsonValue,
        researchRequired: researchTargets.length > 0,
      };
    },
  });
}
