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
