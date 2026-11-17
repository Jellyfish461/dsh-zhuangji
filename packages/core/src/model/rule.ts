/**
 * 规则与结论（10 号契约 §7）。
 *
 * 执行约定（11 号文档 §6.2）：
 *  - evaluate 返回 null = 不适用（字段缺失或对象不齐），不是"通过"
 *  - 字段缺失导致的跳过由 report/gaps.ts 统一收集为 CoverageGap
 *  - 规则抛异常不得崩溃：由 engine 捕获并转为 severity "info" 的"规则执行失败"条目
 */

import type { Build } from "./build.ts";
import type { ResolvedParts } from "./contracts.ts";

export type RuleCategory =
  | "H" // 硬约束：违反 = 点不亮 / 装不上
  | "S" // 软约束：能亮，但性能损失或不推荐
  | "P"; // 偏好：风格与体验

export type Severity = "error" | "warning" | "info";

/**
 * 派生规则的单次求值结果（违规时返回；null = 不适用）。
 * 10 号契约未定义此形状（§7.2 仅给出 evaluate 的返回名），
 * 此处为 MVP-0 的最小实现定义：定位到哪些配置单项 + 消息模板插值。
 */
export interface RuleOutcome {
  /** 违规涉及哪些配置单项（Violation.subjectItemIndexes） */
  subjectItemIndexes: number[];
  /** 消息/建议模板 {a}/{b}… 的插值变量 */
  vars?: Record<string, string | number>;
  /** 依据：证据 ID（MVP-0 派生规则无证据，留空） */
  evidenceRefs?: string[];
  /**
   * 结论依据（契约 v1.7 新增，可选）：`"exact"` 缺省 = 由确切值判定；
   * `"estimated"` = 由档位区间/估计值判定，**不得冒充确定结论**。
   * 由 engine 原样带到 `Violation.basis`。
   */
  basis?: "exact" | "estimated";
}

/** 派生规则：由规格字段纯函数计算，写在代码里 */
export interface DerivedRule {
  id: string;
  category: RuleCategory;
  severity: Severity;
  kind: "derived";
  /** 该规则依赖的字段路径（"{short}.{field}"），用于完整性检查与 CoverageGap 收集 */
  requires: string[];
  /**
   * 规则的适用性判定（契约 v1.5 新增，可选）。
   *
   * 🚨 作用：**过滤掉「不适用」而非「数据缺失」的假缺口。**
   *
   * 例：R10「风冷散热器高度 ≤ 机箱限高」的 `requires` 含 `cooler.heightMm`，
   * 但**水冷没有「风冷高度」这个概念**——该字段为 null 是**不适用**，不是缺数据。
   * 不声明 `appliesWhen` 就会为水冷机器产出 2 条假缺口（实测确认）。
   *
   * 约定（design/10 §7.2）：
   * - 返回 `false` → 规则不适用，`evaluate` 应返回 null，**且不得记缺口**
   * - 省略此字段 → 视为恒适用（向后兼容）
   * - 缺失件本身导致的「无法判定」仍走 `requires` 的缺口记账，不受影响
   */
  appliesWhen?: (parts: ResolvedParts) => boolean;
  /** 纯函数，无副作用，无 IO */
  evaluate: (build: Build, parts: ResolvedParts) => RuleOutcome | null;
  message: string;
  advice: string;
  updatedAt: string;
}

/** 手工知识规则：平台代际知识、BIOS 矩阵、固件问题，写在 YAML 里（M1，今天不实现求值） */
export interface ManualRule {
  id: string;
  category: RuleCategory;
  severity: Severity;
  kind: "manual";
  /** 适用条件，声明式 */
  when: Record<string, unknown>;
  /** 判定表达式，受限 DSL，见 12 号文档 */
  check: string;
  message: string;
  advice: string;
  /** 🚨 知识来源，必填。无来源的手工规则不得合入 */
  sources: string[];
  updatedAt: string;
}

export type Rule = DerivedRule | ManualRule;

export interface Violation {
  ruleId: string;
  category: RuleCategory;
  severity: Severity;
  /** 涉及哪些配置单项（用 rawText 定位，因为未匹配项也要能报） */
  subjectItemIndexes: number[];
  message: string;
  advice: string;
  /** 依据：规则来源 / 证据 ID */
  evidenceRefs: string[];
  /**
   * 结论依据（契约 v1.7 新增，可选）：缺省 `"exact"`；`"estimated"` 表示
   * 该结论基于档位区间或估计值（如"5080 常见长度 330–360mm"），用户可见处必须标注。
   */
  basis?: "exact" | "estimated";
}
