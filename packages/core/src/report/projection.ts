/**
 * 三层投影：同一份体检结果的三种渲染（10 号契约 §8.1；P6 原则）。
 * renderProjection 是确定性文本渲染；自然语言长文由 skill 指导 LLM 基于结构化结果撰写（M4）。
 */

import type {
  AuditReport,
  Build,
  ConclusionLayer,
  DataLayer,
  EvidenceLayer,
  ReportContext,
  ReportProjection,
  Violation,
} from "../model/index.ts";
import { RULES_VERSION } from "../rules/derived/index.ts";

/** 术语表：就地解释，避免小白看不懂 */
export const GLOSSARY: Record<string, string> = {
  硬伤: "装不上或点不亮的问题，必须更换配件才能解决",
  单通道: "只用一根内存时内存带宽减半；两根组成双通道可恢复",
  TDP: "散热设计功耗，CPU/显卡发热量的官方参考值（瓦）",
  PL2: "CPU 允许的持续功耗上限，通常高于标称 TDP",
  冷排: "水冷散热器上安装风扇和冷却液的热交换排，常见 240/280/360mm 规格",
  扣具: "把散热器固定到 CPU 上的金属支架，必须与主板插槽规格匹配",
  "12VHPWR/12V-2x6": "新一代显卡供电接口，可通过转接线由多个 8pin 供电",
  "ATX/MATX/ITX": "主板/机箱的尺寸规格，从大到小；小主板可装大机箱，反之不行",
  EXPO: "AMD 平台的内存一键超频规范",
  "DDR4/DDR5": "内存代际，金手指缺口位置不同，物理不兼容",
  CoverageGap: "信息缺口：体检需要的参数没查到，对应检查被诚实跳过而不是瞎猜",
};

export interface ProjectionInput {
  build: Build;
  ctx: ReportContext;
  violations: Violation[];
  groups: AuditReport["violationGroups"];
  mustClarify: AuditReport["mustClarify"];
  gaps: AuditReport["projection"]["evidence"]["gaps"];
}

/**
 * 缺口按「对用户意味着什么」分组（T-4.5）。
 *
 * 🚨 关键区分：**「缺失」与「未核实」不是一回事**——
 *   - `specMissing` 等：我们**没有数据**（真缺失）
 *   - `lowAuthoritySpec` / `specConflict`：数据有值，但**来源等级不足/存在分歧**（未核实）
 * 混报成「N 项信息缺失」会让用户误以为资料不全（M4 验收实测发现）。
 * `unmatchedPart` 不在此列表：它已由 mustClarify 的「未写具体型号」子句覆盖，避免重复计数。
 */
function summarizeGaps(gaps: ReportProjection["evidence"]["gaps"]): string[] {
  const count = (kinds: string[]): number => gaps.filter((g) => kinds.includes(g.kind)).length;
  const out: string[] = [];
  const n = (v: number, label: string): void => {
    if (v > 0) out.push(`${v} ${label}`);
  };
  n(count(["specMissing"]), "项规格缺失");
  n(count(["missingPrice"]), "项价格未获取");
  n(count(["insufficientEvidence", "lowConfidence"]), "项证据不足");
  n(count(["lowAuthoritySpec"]), "组规格来源等级不足");
  n(count(["specConflict"]), "组规格来源存在分歧");
  // 🚨 这里数的是**缺口条数**，不是品类数（同一品类可能被多条规则各记一次）。
  // 旧文案写「N 个品类缺件」会误导：实测 ZOL 配置单只有 1 个品类缺件，却因为
  // case 被 3 条规则依赖而显示「3 个品类缺件」。
  n(count(["partAbsent"]), "项检查因缺件跳过");
  return out;
}

/** 组装三层投影 */
export function buildProjection(input: ProjectionInput): ReportProjection {
  const { build, ctx, violations, groups, mustClarify, gaps } = input;

  const hardN = groups.hard.length;
  const softN = groups.risk.length + groups.shortcoming.length;
  const clarifyN = mustClarify.length;
  const totalItems = build.items.length;
  const coverageWeak = hardN === 0 && clarifyN > 0 && clarifyN * 2 >= totalItems;
  const gapClauses = summarizeGaps(gaps);

  const parts: string[] = [];
  if (hardN > 0) parts.push(`发现 ${hardN} 处硬伤（装不上/点不亮），必须先改配置`);
  else if (coverageWeak)
    parts.push(
      `本次体检覆盖不足：${clarifyN}/${totalItems} 项型号未收录，已检查的项里未发现硬伤——这不能当作「整机没问题」`,
    );
  else if (softN > 0) parts.push(`未发现装不上的硬伤，但有 ${softN} 条性能/兼容隐患`);
  else parts.push("未发现硬伤与性能隐患");
  if (clarifyN > 0 && !coverageWeak)
    parts.push(
      `${clarifyN} 项型号未收录或未写明，需先向卖家问清`,
    );
  if (gapClauses.length > 0) parts.push(`另有 ${gapClauses.join("、")}，未能完成全部检查`);

  const conclusion: ConclusionLayer = {
    verdict: parts.join("；") + "。",
    budgetDeltaCents: ctx.requirement ? ctx.requirement.budgetCents - build.knownTotalCents : null,
    keyPoints: [...groups.hard, ...groups.shortcoming, ...groups.optional]
      .map((v) => v.message)
      .slice(0, 5),
    risks: [
      ...groups.shortcoming.map((v) => v.message),
      ...gaps.slice(0, 5).map((g) => g.description),
    ].slice(0, 3),
    questionsForSeller: mustClarify.map((m) => m.askSeller),
    glossary: GLOSSARY,
  };

  const data: DataLayer = {
    items: build.items,
    violations,
    diffs: [], // F2 比较（M4）才产生
    performanceComparison: null, // 无性能数据时必须为 null，不得估算
  };

  const evidence: EvidenceLayer = {
    rulesVersion: RULES_VERSION,
    catalogVersion: ctx.catalog.version,
    ruleRefs: [...new Set(violations.map((v) => v.ruleId))],
    evidenceRefs: ctx.evidence,
    gaps,
    generatedAt: ctx.now,
  };

  return { conclusion, data, evidence };
}

/** 渲染某一层为确定性文本（conclusion=默认展示 / data=按需展开 / evidence=审计） */
export function renderProjection(
  p: ReportProjection,
  level: "conclusion" | "data" | "evidence",
): string {
  const lines: string[] = [];
  if (level === "conclusion") {
    lines.push(`【结论】${p.conclusion.verdict}`);
    if (p.conclusion.budgetDeltaCents !== null) {
      const d = p.conclusion.budgetDeltaCents;
      lines.push(`【预算差】${d >= 0 ? `结余 ${d} 分` : `超支 ${-d} 分`}`);
    }
    if (p.conclusion.keyPoints.length > 0) {
      lines.push("【关键点】");
      p.conclusion.keyPoints.forEach((k, i) => lines.push(`  ${i + 1}. ${k}`));
    }
    if (p.conclusion.risks.length > 0) {
      lines.push("【风险】");
      p.conclusion.risks.forEach((r) => lines.push(`  - ${r}`));
    }
    if (p.conclusion.questionsForSeller.length > 0) {
      lines.push("【先问卖家】");
      p.conclusion.questionsForSeller.forEach((q) => lines.push(`  ? ${q}`));
    }
  } else if (level === "data") {
    lines.push("【配置单】");
    p.data.items.forEach((it, i) => {
      const name = it.partId ?? it.rawText;
      lines.push(`  ${i + 1}. [${it.category}] ${name}（匹配：${it.matchConfidence}）`);
    });
    lines.push("【违规明细】");
    if (p.data.violations.length === 0) lines.push("  （无）");
    p.data.violations.forEach((v) => {
      lines.push(`  [${v.severity}] ${v.ruleId}：${v.message}`);
      lines.push(`     ↳ 建议：${v.advice}`);
    });
  } else {
    lines.push(
      `【版本】rules=${p.evidence.rulesVersion} catalog=${p.evidence.catalogVersion} 生成于 ${p.evidence.generatedAt}`,
    );
    lines.push(
      `【触发规则】${p.evidence.ruleRefs.length > 0 ? p.evidence.ruleRefs.join("、") : "（无）"}`,
    );
    lines.push(`【信息缺口】共 ${p.evidence.gaps.length} 条`);
    p.evidence.gaps.forEach((g, i) => {
      lines.push(`  ${i + 1}. [${g.kind}] ${g.description}`);
      if (g.remediation) lines.push(`     ↳ 你能做：${g.remediation}`);
    });
  }
  return lines.join("\n");
}
