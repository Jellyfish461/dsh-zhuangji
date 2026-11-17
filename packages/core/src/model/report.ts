/** 报告与三层投影（10 号契约 §8） */

import type { Cents } from "./common.ts";
import type { Build, BuildItem } from "./build.ts";
import type { Category } from "./category.ts";
import type { PerformanceComparison } from "./contracts.ts";
import type { EvidenceRecord } from "./evidence.ts";
import type { Violation } from "./rule.ts";

/** 三层投影（同一份结果，三种渲染） */
export interface ReportProjection {
  conclusion: ConclusionLayer; // 默认展示
  data: DataLayer; // 按需展开
  evidence: EvidenceLayer; // 审计用
}

export interface ConclusionLayer {
  /** 一句话结论 */
  verdict: string;
  /** 预算差（分）。正数 = 结余 */
  budgetDeltaCents: Cents | null;
  /** 最多 5 条关键理由 */
  keyPoints: string[];
  /** 最多 3 条风险 */
  risks: string[];
  /** 可直接复制给卖家的话术 */
  questionsForSeller: string[];
  /** 术语就地解释，避免小白看不懂 */
  glossary: Record<string, string>;
}

export interface DataLayer {
  items: BuildItem[];
  violations: Violation[];
  /** 量化差异，用于 F2 比较 */
  diffs: DiffItem[];
  performanceComparison: PerformanceComparison | null;
}

export interface EvidenceLayer {
  rulesVersion: string;
  catalogVersion: string;
  /** 每条结论 → 规则 ID */
  ruleRefs: string[];
  /** 每条证据 → 记录 ID */
  evidenceRefs: EvidenceRecord[];
  /** 显式的数据缺口，禁止静默省略 */
  gaps: CoverageGap[];
  generatedAt: string;
}

export interface CoverageGap {
  /**
   * 缺口类型。语义定义见 design/10 §8.1 —— 每一种对应**完全不同的补救动作**。
   * 关键区分：`partAbsent`（用户漏配件）与 `specMissing`（我们缺数据）的
   * 补救方向恰好相反， remediation 必须分别对正确的一方说话。
   */
  kind:
    // —— 输入侧：用户给的信息不全 ——
    | "unmatchedPart" // 型号未识别
    | "partAbsent" // v1.4 新增：配置单里没有该品类（用户漏了配件）
    // —— 数据侧：我们自己的数据不全 ——
    | "specMissing" // v1.4 新增：型号库中该规格字段为 null
    | "lowAuthoritySpec" // v1.2 新增：字段有值，但仅来自 S3/unknown 级来源
    | "specConflict" // v1.2 新增：同一字段有来源间分歧
    | "missingPrice" // 未获取到价格
    | "insufficientEvidence" // 证据样本量不足，不出结论
    | "lowConfidence" // 综合置信度过低
    // —— 已废弃（v1.4 起语义过载，代码不得再产生）——
    | "sourceUnavailable";
  description: string;
  affectedItemIndexes: number[];
  /** 一句话说明用户能做什么 */
  remediation: string | null;
}

export interface AuditReport {
  build: Build;
  projection: ReportProjection;
  /** 信息不足项，优先级最高的输出 */
  mustClarify: MustClarifyItem[];
  violationGroups: {
    hard: Violation[]; // 必须改
    risk: Violation[]; // 建议问清
    shortcoming: Violation[]; // 性能短板
    optional: Violation[]; // 可选优化
  };
}

export interface MustClarifyItem {
  itemIndex: number;
  rawText: string;
  reason: string;
  /** 例如 "电源只写了'金牌 750W'，未给型号" */
  askSeller: string;
}

export interface ComparisonReport {
  buildA: Build;
  buildB: Build;
  /** 可比性归一化说明。若不可比，必须显式说明 */
  normalization: {
    comparable: boolean;
    adjustments: string[];
    blockedBy: string[] | null;
  };
  diffs: DiffItem[];
  recommendation: ConditionalRecommendation;
  upgradePath: UpgradePath[];
}

export interface DiffItem {
  category: Category;
  itemAIndex: number | null;
  itemBIndex: number | null;
  /** 按对目标用途的影响权重排序 */
  impactWeight: number;
  summary: string;
  favors: "A" | "B" | "tie" | "unknown";
}

/** 🚨 结论必须条件化，禁止"五五开，看你喜好" */
export interface ConditionalRecommendation {
  hasClearWinner: boolean;
  /** 若无明确赢家，必须给出条件分支，不得留空 */
  branches: Array<{
    condition: string; // 如「如果你是 1080p 高刷电竞」
    choice: "A" | "B" | "neither";
    reason: string;
  }>;
}

export interface UpgradePath {
  from: string;
  to: string;
  costDeltaCents: Cents | null;
  /** 连带成本：换 CPU 往往要换主板 */
  dependentChanges: string[];
  note: string;
}
