/**
 * 模块间接口签名类型（10 号契约 §9，冻结）。
 *
 * §9 冻结的函数签名（实现不得改变参数顺序或返回类型）：
 *
 *   // packages/core/src/catalog/index.ts
 *   export function loadCatalog(dataDir: string): Promise<Catalog>;
 *   export function findByVariantKey(c: Catalog, key: VariantKey): Part | null;
 *   export function matchByTitle(c: Catalog, title: string): TitleMatch;        // [M2]
 *
 *   // packages/core/src/rules/index.ts
 *   export function evaluateRules(
 *     build: Build, resolved: ResolvedParts, rules: Rule[], ctx: RuleContext,
 *   ): Violation[];
 *
 *   // packages/core/src/extract/index.ts                                        // [M2]
 *   export function extractPriceObservations(raw: RawFetchResult, catalog: Catalog): PriceObservation[];
 *   export function parseBuildText(rawText: string, catalog: Catalog): Build;
 *
 *   // packages/core/src/evidence/index.ts                                       // [M3]
 *   export function buildEvidenceCard(partId: string, records: EvidenceRecord[], options: EvidenceOptions): EvidenceCard;
 *
 *   // packages/core/src/report/index.ts
 *   export function auditBuild(build: Build, ctx: ReportContext): AuditReport;
 *   export function compareBuilds(a: Build, b: Build, ctx: ReportContext): ComparisonReport;  // [M4]
 *   export function renderProjection(p: ReportProjection, level: "conclusion" | "data" | "evidence"): string;
 *
 *   // packages/core/src/money.ts
 *   export function toCny(cents: Cents): number;
 *   export function fromCny(yuan: number): Cents;
 *   export function sumCents(xs: Cents[]): Cents;
 *   export function formatCny(cents: Cents): string;
 *
 * 本文件只承载 §9.1 的共享接口类型（纯类型，零运行时依赖）；
 * 函数签名由上述各实现模块逐一对应实现。
 */

import type { MatchCandidate, MatchConfidence } from "./build.ts";
import type { SpecObservationInput } from "./authority.ts";
import type { CoreCategory } from "./category.ts";
import type { Requirement } from "./requirement.ts";
import type { EvidenceRecord } from "./evidence.ts";
import type { Part } from "./part.ts";
import type { PriceObservation, PriceSourceId } from "./price.ts";
import type { Rule } from "./rule.ts";
import type { VariantKey } from "./variant.ts";

export interface Catalog {
  version: string;
  updatedAt: string;
  parts: Part[];
  byVariantKey: Map<VariantKey, Part>;
  byId: Map<string, Part>;
}

export interface ResolvedParts {
  /** 按 BuildItem 索引对齐。未匹配的项为 null */
  byItemIndex: Array<Part | null>;
  /** 品类索引（稀疏），便于规则快速取件 */
  byCategory: Partial<Record<CoreCategory, Part>>;
}

export interface RuleContext {
  requirement: Requirement | null;
  /** 平台知识表（AM5 分频上限等） */
  platformTable: PlatformTable;
  now: string;
}

export interface RawFetchResult {
  url: string;
  sourceId: PriceSourceId;
  fetchedAt: string;
  /** 原始响应文本，未加工 */
  text: string;
  /** HTTP 状态，用于判断是否被拦截 */
  status: number;
}

export interface TitleMatch {
  partId: string | null;
  variantKey: VariantKey | null;
  confidence: MatchConfidence;
  candidates: MatchCandidate[];
  /** 抽取出的结构化字段，供调试 */
  extracted: Record<string, unknown>;
}

export interface PlatformTable {
  version: string;
  /** 如 { AM5: { if1to1MaxMts: 6400 } } */
  platforms: Record<string, Record<string, number | string>>;
}

export interface ReportContext extends RuleContext {
  catalog: Catalog;
  rules: Rule[];
  evidence: EvidenceRecord[];
  pricing: PriceObservation[];
  /**
   * 运行时规格观测（契约 v1.8 新增，可选）。
   *
   * agent 用 DSH 的 `web_search`/`web_fetch` 查到规格后，按 `SpecObservationInput`
   * 提交；`resolveParts` 会把它们合并进瞬时 Part（最高等级优先、冲突标记）。
   * 缺省 = 不注入观测（纯离线判定）。
   */
  specObservations?: SpecObservationInput[];
}

export interface EvidenceOptions {
  minSampleSize: number;
}

export interface PerformanceComparison {
  basis: string; // 比较基准，如 "1440p 游戏"
  /** 相对性能差，正数表示 A 优于 B */
  relativeDeltaPct: number | null;
  /** 🚨 数据不足时必须为 null，不得估算 */
  note: string;
}
