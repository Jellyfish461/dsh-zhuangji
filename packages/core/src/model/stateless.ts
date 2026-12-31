/**
 * v3.0 无状态工具契约。
 *
 * 所有字段都描述调用方带来的信息，不表示插件已经独立核实来源。
 * 金额一律是整数分；缺失必须用 null，不得用 0 或空字符串代替。
 */

import type { Cents } from "./common.ts";
import type { Category } from "./category.ts";
import type { DeclaredSpecs } from "./build.ts";
import type { CoverageGap, DiffItem, ConditionalRecommendation, UpgradePath } from "./report.ts";
import type { Requirement } from "./requirement.ts";
import type { Violation } from "./rule.ts";

export type OfferStock = "inStock" | "outOfStock" | "unknown";

export interface ObservedOffer {
  platform: string | null;
  store: string | null;
  url: string | null;
  model: string;
  sku: string | null;
  priceCents: Cents | null;
  stock: OfferStock | null;
  specs: DeclaredSpecs;
  sourceQuote: string | null;
  observedAt: string | null;
}

export interface StatelessBuildItem {
  category: Category;
  quantity: number;
  rawText: string;
  brand: string | null;
  model: string | null;
  specs: DeclaredSpecs;
  offers: ObservedOffer[];
  priceCents: Cents | null;
  bundleId: string | null;
}

export interface StatelessBuild {
  id: string | null;
  items: StatelessBuildItem[];
}

export interface InputIssue {
  path: string;
  code: "missing" | "type" | "enum" | "amount" | "field" | "range" | "bundle" | "url" | "time";
  message: string;
  itemIndex?: number;
}

export type StatelessGapKind =
  | CoverageGap["kind"]
  | "incompleteObservation"
  | "ambiguousPrice"
  | "bundleIssue"
  | "invalidCandidate";

export interface StatelessGap extends Omit<CoverageGap, "kind"> {
  kind: StatelessGapKind;
}

export interface UnverifiedObservation {
  side?: "A" | "B";
  itemIndex: number;
  category: Category;
  field: "priceCents" | string;
  value: string | number | boolean | string[] | number[] | null;
  reason: string;
  offerIndex: number | null;
  url: string | null;
  observedAt: string | null;
}

export interface PriceSummary {
  knownTotalCents: Cents;
  totalIsComplete: boolean;
  missingPriceItemIndexes: number[];
  bundleIds: string[];
}

export interface BudgetSummary extends PriceSummary {
  budgetCents: Cents | null;
  budgetFlexibility: Requirement["budgetFlexibility"] | null;
  budgetStatus: "feasible" | "tight" | "over" | "unknown";
  budgetDeltaCents: Cents | null;
}

export interface ToolConclusion {
  verdict: string;
  keyPoints: string[];
  risks: string[];
  nextActions: string[];
  budget: BudgetSummary | null;
}

export interface ToolEvidence {
  contractVersion: "3.0.0";
  generatedAt: string;
  rulesVersion: string;
  ruleRefs: string[];
  gaps: StatelessGap[];
  unverified: UnverifiedObservation[];
  inputIssues: InputIssue[];
  assumptions: string[];
  basis: string[];
}

export interface ResolvedItemData {
  index: number;
  category: Category;
  quantity: number;
  rawText: string;
  brand: string | null;
  model: string | null;
  specs: DeclaredSpecs;
  offers: ObservedOffer[];
  priceCents: Cents | null;
  priceBasis: "explicit" | "singleOffer" | "lowestOffer" | null;
  bundleId: string | null;
}

export interface AuditToolData {
  build: StatelessBuild;
  items: ResolvedItemData[];
  price: PriceSummary;
  budget: BudgetSummary;
  violations: Violation[];
  violationGroups: {
    hard: Violation[];
    risk: Violation[];
    shortcoming: Violation[];
    optional: Violation[];
  };
  ruleRefs: string[];
}

export interface AuditToolOutput {
  ok: boolean;
  status: "ok" | "invalid";
  conclusion: ToolConclusion;
  data: AuditToolData;
  evidence: ToolEvidence;
  gaps: StatelessGap[];
  inputErrors: InputIssue[];
}

export interface CompareSideAudit {
  violations: Violation[];
  violationGroups: AuditToolData["violationGroups"];
  price: PriceSummary;
  budget: BudgetSummary;
  ruleRefs: string[];
  gaps: StatelessGap[];
  unverified: UnverifiedObservation[];
}

export interface CompareToolData {
  buildA: StatelessBuild;
  buildB: StatelessBuild;
  itemsA: ResolvedItemData[];
  itemsB: ResolvedItemData[];
  comparison: {
    normalized: {
      a: StatelessBuild;
      b: StatelessBuild;
    };
    normalization: {
      comparable: boolean;
      adjustments: string[];
      blockedBy: string[] | null;
    };
    diffs: DiffItem[];
    recommendation: ConditionalRecommendation;
    upgradePath: UpgradePath[];
  };
  auditA: CompareSideAudit;
  auditB: CompareSideAudit;
  requirement: Requirement | null;
  requirementIssues: string[];
  requirementAssumptions: string[];
}

export interface ComparisonStatelessGap extends StatelessGap {
  side: "A" | "B";
}

export interface CompareToolOutput {
  ok: boolean;
  status: "ok" | "invalid";
  conclusion: ToolConclusion;
  data: CompareToolData;
  evidence: Omit<ToolEvidence, "gaps" | "unverified"> & {
    gaps: ComparisonStatelessGap[];
    unverified: UnverifiedObservation[];
    ruleRefsA: string[];
    ruleRefsB: string[];
  };
  gaps: ComparisonStatelessGap[];
  inputErrors: InputIssue[];
}

export interface BuildRouteItemData {
  category: Category;
  quantity: number;
  rawText: string;
  brand: string;
  model: string;
  specs: DeclaredSpecs;
  priceCents: Cents;
  bundleId: string | null;
  selectedOffer: ObservedOffer | null;
  priceSourceStatus: "complete" | "incomplete" | "callerOnly";
  reason: string;
  risks: string[];
}

export interface BuildRouteData {
  routeId: string;
  tier: "balanced" | "gpu" | "cpu";
  items: BuildRouteItemData[];
  totalCents: Cents;
  price: PriceSummary;
  budget: BudgetSummary;
  budgetStatus: "within" | "stretch" | "over" | "unknown";
  rulesVersion: string;
  ruleRefs: string[];
  gaps: StatelessGap[];
  unverified: UnverifiedObservation[];
  violations: Violation[];
}

export interface BuildRejectedCandidate {
  category: Category | null;
  rawText: string | null;
  reason: string;
}

export interface BuildToolData {
  requirement: Requirement | null;
  routes: BuildRouteData[];
  minimumBudgetCents: Cents | null;
  rejectedCandidates: BuildRejectedCandidate[];
  questions: string[];
}

export interface BuildToolOutput {
  ok: boolean;
  status: "ok" | "needInput" | "infeasible" | "invalid";
  conclusion: ToolConclusion;
  data: BuildToolData;
  evidence: ToolEvidence;
  gaps: StatelessGap[];
  inputErrors: InputIssue[];
}
