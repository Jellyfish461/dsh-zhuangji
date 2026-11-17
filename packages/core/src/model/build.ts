/**
 * 配置单（10 号契约 §4.2 / §4.3）。
 * BuildItem 是本模型最重要的设计：
 *  - partId: null + rawText 保留 → 「未写型号」这一事实不会丢失（P5 原则的类型级落实）
 *  - priceCents: Cents | null → 缺失不得用 0 代替
 *  - 没有 assumedPartId 之类的字段 → 「猜测的型号」在类型上无法表示
 */

import type { Cents } from "./common.ts";
import type { Category } from "./category.ts";
import type { EvidenceGrade } from "./evidence.ts";
import type { VariantKey } from "./variant.ts";

export interface Build {
  id: string;
  items: BuildItem[];
  /** 已知价格合计（分）。未知价格的项不计入 */
  knownTotalCents: Cents;
  /** 存在未知价格的项时，此字段标记总额不完整 */
  totalIsComplete: boolean;
  budgetStatus: BudgetStatus;
  /** 配置单来源，用于报告中的可比性判断 */
  origin: BuildOrigin;
  createdAt: string;
  /**
   * F1 生成回执（契约 v1.13）。
   *
   * 只有 `zhuangji_build` 真正生成的 Build 才带有效回执；`zhuangji_audit`
   * 拒绝按 `origin.kind="generated"` 复检没有回执或回执与内容不匹配的配置单。
   */
  generationReceipt?: GenerationReceipt | null;
}

export type BudgetStatus = "feasible" | "tight" | "over" | "infeasible" | "unknown";

export interface BuildOrigin {
  kind: "userText" | "userManual" | "vendor" | "generated" | "zolLike";
  /** 原始文本，保留以备回溯与人工核对 */
  rawText: string | null;
  label: string | null; // 如 "整机商A"
}

export interface GenerationReceipt {
  receiptId: string;
  issuedAt: string;
  expiresAt: string;
  buildHash: string;
  tool: "zhuangji_build";
}

export interface BuildItem {
  category: Category;
  quantity: number;

  /**
   * 匹配到的型号。null 表示未匹配到。
   * 🚨 绝不使用"猜测的型号"填充此字段。
   */
  partId: string | null;

  /**
   * 原始文本片段，永远保留。
   * 无论 partId 是否匹配成功，这个字段都必须有值。
   */
  rawText: string;

  /** 型号匹配的置信度。partId 为 null 时必为 "none" */
  matchConfidence: MatchConfidence;

  /** 匹配候选，供用户人工确认。最多 3 个 */
  matchCandidates: MatchCandidate[];

  /** 该项的价格（分）。null = 未获取，不得用 0 代替 */
  priceCents: Cents | null;

  /** 价格来源与证据等级 */
  priceRefs: PriceObservationRef[];

  /**
   * 原子套装价格单元（契约 v1.13）。
   *
   * 同一 `bundleId` 的多个 item 共享一个不可拆分的整包价：每个成员都记录
   * 同一个 `priceCents`（套装总价），但 `knownTotalCents` 只计一次。
   */
  bundleId?: string | null;

  /**
   * **已写明的关键规格**（契约 v1.7 新增，可选）。
   *
   * 用途：即使没有匹配到 SKU，也能用这些值参与判定。
   * 例：`{ wattageW: 850, efficiency: "gold" }`、`{ chipset: "rtx5080", vramGb: 16 }`。
   *
   * 约束：
   *  - 键名与本品类 `specs` 的字段名一致（见 `docs/PROJECT.md` §5.2 的判定字段清单）；
   *  - **未知就是不存在**，不要写 `null` 占位（与全局约定一致）；
   *  - 来源等级记为 `unknown`（用户声明，未经核实）→ 见 `Part.specAuthority`。
   */
  declared?: DeclaredSpecs;
}

/**
 * 用户/文本中已明确写出的关键规格。
 *
 * 🚨 这里刻意用**宽松的索引签名**而不是 8 个品类各写一个大联合：
 * 字段集合会随判定需要演进，写死联合会让每次加字段都变成契约变更。
 * 类型宽松的代价由 `validateBuildInput` 的**按品类白名单**兜住（未知键会被剔除并记账）。
 */
export type DeclaredSpecs = Record<string, string | number | boolean | string[] | number[]>;

export type MatchConfidence =
  | "exact" // 完全确定
  | "high" // 高置信
  | "low" // 低置信，需用户确认
  | "none"; // 未匹配

export interface MatchCandidate {
  partId: string;
  variantKey: VariantKey;
  displayName: string;
  /** 0–1 */
  score: number;
  /** 为什么是这个候选，用于可解释性 */
  reason: string;
}

export interface PriceObservationRef {
  observationId: string;
  sourceId: string;
  grade: EvidenceGrade;
  observedAt: string;
  /** 价格证据来源：工具抓取商品页，或用户自行确认。缺省按工具页处理。 */
  sourceKind?: "tool" | "user";
}
