/**
 * 规则引擎：执行 + 冲突消解基础（11 号文档 §6；20 号文档 §3.4）。
 *
 * 三条执行约定：
 *  1. evaluate 返回 null = 不适用（字段缺失或对象不齐），跳过不算违规，也不是"通过"
 *  2. 字段缺失的记账（CoverageGap）不在这里做，由 report/gaps.ts 基于规则 requires 统一收集
 *  3. 规则抛异常不得让整个流程崩溃：捕获后转为 severity "info" 的"规则执行失败"条目
 *
 * 冲突消解（11 号 §6.3）在 MVP-0 的落地形式 = 输出按 severity 稳定排序
 * （error → warning → info，硬伤永远压过建议）；更细的权威等级/用途权重消解属后续里程碑。
 */

import type {
  Build,
  Category,
  CoreCategory,
  DerivedRule,
  Part,
  ResolvedParts,
  Rule,
  RuleContext,
  RuleOutcome,
  Severity,
  Violation,
} from "../model/index.ts";

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** `requires` 里的短前缀 → 品类（与 gaps.ts 的同名映射保持一致） */
const SHORT_TO_CATEGORY: Record<string, CoreCategory> = {
  cpu: "cpu",
  mb: "motherboard",
  mem: "memory",
  gpu: "gpu",
  psu: "psu",
  cooler: "cooler",
  case: "case",
  storage: "storage",
};

/** 字段级权威等级（只在瞬时 Part 上有意义；缺省按最低处理） */
function fieldRank(part: ResolvedParts["byCategory"][CoreCategory], field: string): number {
  const explicit = part?.specAuthority?.[field];
  return explicit === undefined ? 0 : AUTHORITY_RANK[explicit];
}

const AUTHORITY_RANK: Record<string, number> = {
  "S1-official": 3,
  "S2-curated": 2,
  "S3-aggregator": 1,
  unknown: 0,
};

/**
 * 这条规则是否依赖**非权威证据**（瞬时 Part 上的用户声明值或 S3/unknown 观测）。
 *
 * 依赖 → 结论标 `estimated`，并把 error 降为 warning（`docs/PROJECT.md` §6）。
 * 🚨 只对 `declared:*` 瞬时 Part 生效：型号库条目的来源等级由 `gaps.ts` 单独记账，
 * 不改变既有 H 级规则在库数据上的行为。
 */
function ruleUsesWeakEvidence(rule: DerivedRule, resolved: ResolvedParts): boolean {
  return rule.requires.some((req) => {
    const dot = req.indexOf(".");
    if (dot <= 0) return false;
    const category = SHORT_TO_CATEGORY[req.slice(0, dot)];
    if (category === undefined) return false;
    const part = resolved.byCategory[category];
    if (!part || !part.id.startsWith("declared:")) return false;
    return fieldRank(part, req.slice(dot + 1)) <= AUTHORITY_RANK["S3-aggregator"];
  });
}

/**
 * 该 H 级规则依赖的字段里，是否存在**多来源冲突**（契约 v1.8 / T11）。
 * 冲突时不出 H 级结论；缺口层会产出 `specConflict` 说明原因。
 */
function ruleHasConflict(rule: DerivedRule, resolved: ResolvedParts): boolean {
  return rule.requires.some((req) => {
    const dot = req.indexOf(".");
    if (dot <= 0) return false;
    const category = SHORT_TO_CATEGORY[req.slice(0, dot)];
    if (category === undefined) return false;
    const part = resolved.byCategory[category];
    return part?.specConflicts?.includes(req.slice(dot + 1)) === true;
  });
}

/**
 * 运行时取值防卫（P5：信息缺失是一等公民）。
 * 型号库来自不受控 JSON：即使某字段在类型上声明为非空（如 [req] 的 number），
 * 运行时也可能是 null（数据缺陷）。规则层对每一个参与判定的字段都必须过 pick()，
 * 得 null 即返回 null（不适用）并交给 CoverageGap 收集器记账 —— 绝不猜、不静默误判。
 */
export function pick<T>(v: T | null | undefined): T | null {
  return v === undefined || v === null ? null : v;
}

/** 取该品类的第一个已匹配型号（未匹配 / 缺失 → null） */
export function partOf(parts: ResolvedParts, category: CoreCategory): Part | null {
  return parts.byCategory[category] ?? null;
}

/** 该型号对应的 BuildItem 下标（找不到 → -1；用于 Violation.subjectItemIndexes） */
export function indexOfPart(build: Build, part: Part | null): number {
  if (!part) return -1;
  return build.items.findIndex((it) => it.partId === part.id);
}

/** 配置单中某品类的全部条目下标（含未匹配项 —— 它们也必须能被规则定位） */
export function itemsOfCategory(build: Build, category: Category): number[] {
  const idx: number[] = [];
  build.items.forEach((it, i) => {
    if (it.category === category) idx.push(i);
  });
  return idx;
}

/** 把 "{a}/{b}" 占位符替换为求值变量 */
export function renderTemplate(
  tpl: string,
  vars: Record<string, string | number> | undefined,
): string {
  if (!vars) return tpl;
  return tpl.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (whole, key: string) =>
    key in vars ? String(vars[key]) : whole,
  );
}

function toViolation(rule: Rule, outcome: RuleOutcome): Violation {
  // DerivedRule 与 ManualRule 都带这四个静态字段（manual 的求值属 M1，此处仅组装修改项）
  const r = rule as {
    id: string;
    category: Rule["category"];
    severity: Severity;
    message: string;
    advice: string;
  };
  return {
    ruleId: r.id,
    category: r.category,
    severity: r.severity,
    subjectItemIndexes: outcome.subjectItemIndexes.filter((i) => i >= 0),
    message: renderTemplate(r.message, outcome.vars),
    advice: renderTemplate(r.advice, outcome.vars),
    evidenceRefs: outcome.evidenceRefs ?? [],
    basis: outcome.basis ?? "exact",
  };
}

/**
 * 执行规则集（10 号契约 §9 冻结签名）。
 * 返回结果按 severity 排序：error → warning → info（同级别保持注册顺序）。
 */
export function evaluateRules(
  build: Build,
  resolved: ResolvedParts,
  rules: Rule[],
  _ctx: RuleContext,
): Violation[] {
  const out: Violation[] = [];
  for (const rule of rules) {
    try {
      if (rule.kind !== "derived") continue; // 手工知识规则的求值属 M1
      // 契约 v1.5：规则声明不适用 → 不求值（evaluate 与缺口记账都跳过）
      if (rule.appliesWhen && !rule.appliesWhen(resolved)) continue;
      // 契约 v1.8 / T11：依赖字段存在多来源冲突 → **不出 H 级结论**
      if (rule.category === "H" && ruleHasConflict(rule, resolved)) continue;
      const outcome = rule.evaluate(build, resolved);
      if (outcome !== null) {
        const usesDeclared = ruleUsesWeakEvidence(rule, resolved);
        const violation = toViolation(rule, {
          ...outcome,
          // 规则自己声明了 basis（如区间规则）优先；否则看是否吃到了用户声明值
          basis: outcome.basis ?? (usesDeclared ? "estimated" : "exact"),
        });
        // 分级门控（`docs/PROJECT.md` §6）：证据只来自用户声明（authority=unknown）时，
        // **不得出 H 级结论**——降为 warning，并在建议里说明依据。
        if (usesDeclared && violation.severity === "error") {
          violation.severity = "warning";
          violation.advice = `${violation.advice}（本项依据你提供的参数推算，未经官方源核实；确认型号后可升级为确定结论。）`;
        }
        out.push(violation);
      }
    } catch (err) {
      out.push({
        ruleId: rule.id,
        category: rule.category,
        severity: "info",
        subjectItemIndexes: [],
        message: `规则 ${rule.id} 执行失败：${err instanceof Error ? err.message : String(err)}`,
        advice: "该规则本次未生效；体检结果可能不完整，请把此问题反馈给开发者。",
        evidenceRefs: [],
      });
    }
  }
  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
