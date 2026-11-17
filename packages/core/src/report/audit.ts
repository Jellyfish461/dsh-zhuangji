/**
 * F3 配置体检（20 号文档 §3.5 —— 今天的核心交付物）。
 *
 * 数据流（11 号 §5.1 的 ③–⑥）：fixture 已把 ①② 的结果准备好，
 * 本模块从 ResolvedParts 开始：求值规则 → 分组 → mustClarify → gaps → 三层投影。
 */

import { resolveParts } from "../catalog/index.ts";
import type { AuditReport, Build, ReportContext, Violation } from "../model/index.ts";
import { evaluateRules } from "../rules/engine.ts";
import { buildMustClarify } from "./clarify.ts";
import { collectCoverageGaps } from "./gaps.ts";
import { buildProjection } from "./projection.ts";

/**
 * 违规分组（10 号契约 §8.2 四组的 MVP-0 映射）。
 *
 * 🚨 分组以**最终 severity** 为准，而不是规则原始 H/S/P 类别：
 * 声明值触发的 H 规则会被确定性降级为 warning，此时它不能再进入 hard 组，
 * 更不能参与 F2 胜负或 F1 方案过滤。`category` 只描述规则语义，`severity`
 * 才描述本次证据强度下能否下硬结论。
 */
function groupViolations(violations: Violation[]): AuditReport["violationGroups"] {
  const groups: AuditReport["violationGroups"] = {
    hard: [],
    risk: [],
    shortcoming: [],
    optional: [],
  };
  for (const v of violations) {
    if (v.severity === "error") {
      groups.hard.push(v);
    } else if (v.severity === "warning") {
      if (v.category === "S") groups.shortcoming.push(v);
      else groups.risk.push(v);
    } else {
      groups.optional.push(v);
    }
  }
  return groups;
}

/** F3 体检主入口（10 号契约 §9 冻结签名） */
export function auditBuild(build: Build, ctx: ReportContext): AuditReport {
  // 传 ctx.now：声明规格构造的瞬时 Part 需要可复现的时间戳（测试与体检结果一致）
  const resolved = resolveParts(build, ctx.catalog, ctx.now, ctx.specObservations);
  const violations = evaluateRules(build, resolved, ctx.rules, ctx);
  const violationGroups = groupViolations(violations);
  const mustClarify = buildMustClarify(build, resolved);
  const gaps = collectCoverageGaps(build, resolved, ctx.rules);

  const projection = buildProjection({
    build,
    ctx,
    violations,
    groups: violationGroups,
    mustClarify,
    gaps,
  });

  return { build, projection, mustClarify, violationGroups };
}
