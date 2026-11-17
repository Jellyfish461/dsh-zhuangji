/** F1 配置生成结果（契约 v1.12）。 */

import type { Build } from "./build.ts";
import type { Cents } from "./common.ts";
import type { Category } from "./category.ts";
import type { AuditReport, CoverageGap } from "./report.ts";
import type { Requirement } from "./requirement.ts";

export interface GenerationResult {
  status: "feasible" | "infeasible" | "needInput";
  options: GeneratedOption[];
  /** 可生成方案的最低预算；没有可核实候选时为 null。 */
  minimumBudgetCents: Cents | null;
  gaps: CoverageGap[];
  /** needInput 时尚无可归一化需求，因此允许多为 null。 */
  requirement: Requirement | null;
}

export interface GeneratedOption {
  tier: "balanced" | "gpu" | "cpu";
  build: Build;
  audit: AuditReport;
  reasons: Array<{
    category: Category;
    reason: string;
  }>;
}

/** v1.10：日报/行情稿形成的估算区间，不等同于成交价。 */
export interface PriceEstimate {
  category: Category;
  bundleId: string | null;
  includedCategories: Category[];
  brand: string;
  model: string;
  estimatedMinCents: Cents;
  estimatedMaxCents: Cents;
  sourceUrl: string;
  sourceTitle: string;
  /** 行情页中同时包含该型号与价格的逐字引用。 */
  sourceQuote: string;
  publishedAt: string;
  fetchedAt: string;
  basis: "marketEstimate";
}

export interface GenerationDraftRoute {
  id: string;
  label: "balanced" | "gpu" | "cpu";
  build: Build;
  estimates: PriceEstimate[];
  estimatedMinCents: Cents;
  estimatedMaxCents: Cents;
  budgetStatus: "within" | "stretch" | "over";
}

/** v1.10：估算草案与逐件确认状态。 */
export interface GenerationDraft {
  status: "estimated" | "collectingQuotes" | "ready";
  build: Build;
  estimates: PriceEstimate[];
  pendingCategories: Category[];
  confirmedCategories: Category[];
  nextConfirmCategory: Category | null;
  /** 不超过 3 条完整估算路线。 */
  options: GenerationDraftRoute[];
  selectedOptionId: string;
}
