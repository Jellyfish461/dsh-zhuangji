/**
 * 数据层 [req] 强制（契约 design/10 §1.6 v1.3 澄清的三层职责划分，T-1.4）。
 *
 *  - 类型层：能表示缺失（T | null）—— 宽松
 *  - **数据校验层（本文件）**：拒绝或标记缺 [req] 的条目 —— 严格
 *  - 规则层：一律不信任类型，pick() 运行时 null 防卫 —— 防御性
 *
 * [req] 语义 = "型号库中该字段应当有值"（数据质量要求），**不是类型约束**。
 * 缺 [req] 的条目标记为 incomplete；`loadCatalog` 有开关决定是否排除，
 * 绝不静默通过（P5：缺就是缺，不猜、不静默跳过）。
 */

import type { Category, CoreCategory, Part } from "../model/index.ts";

/**
 * 各品类的 [req] 字段（契约 §3.2 的 [req] 注解清单）。
 * 路径相对 specs（"socket" = specs.socket）；Part 自身字段的 [req] 单列。
 */
const REQ_SPEC_FIELDS: Record<Exclude<Category, "monitor" | "keyboard_mouse" | "fan" | "os" | "other">, readonly string[]> = {
  cpu: ["socket", "cores", "threads", "tdpW", "hasIgpu", "memoryTypes", "generation"],
  motherboard: ["socket", "chipset", "formFactor", "memoryType", "memorySlots", "m2Slots", "hasFrontUsbC"],
  gpu: ["chipset", "vramGb", "lengthMm", "powerConnectors", "tdpW"],
  memory: ["memoryType", "totalCapacityGb", "kitCount", "perStickGb", "speedMts", "expoProfile", "xmpProfile"],
  storage: ["interface", "capacityGb"],
  psu: ["wattageW"],
  cooler: ["type", "tdpRatingW", "supportedSockets"],
  case: ["supportedFormFactors", "maxGpuLengthMm", "maxCoolerHeightMm"],
};

/** Part 自身层面的 [req]（契约 §3.1）：存在即可（数组允许空？aliases 允许空，其余非空数组）
 *
 * 🚨 **`releaseYear` 刻意不在此清单**（契约 v1.6）：它的 `null` 是**有意义的取值**
 * （"上游未提供发布年份"），不是数据缺陷。若按 [req] 处理，全库 12652 条都会变成
 * incomplete——那就把"年份未知"这个正常事实误报成了数据质量问题。
 * 该字段的存在性由**类型系统**强制（`Part.releaseYear` 为必填键，构造时漏写即编译报错）。
 */
const REQ_PART_FIELDS: readonly string[] = [
  "id",
  "category",
  "variantKey",
  "brand",
  "brandKey",
  "model",
  "modelKey",
  "aliases",
  "lifecycle",
  "sources",
  "updatedAt",
];

/** [req] 数组字段：空数组视为缺失（有类型无值 = 数据缺口，如 memoryTypes: []）。
 *  键与校验路径一致：Part 层原名、specs 层带 "specs." 前缀 */
const REQ_ARRAY_FIELDS: ReadonlySet<string> = new Set([
  "aliases",
  "sources",
  "specs.memoryTypes",
  "specs.powerConnectors",
  "specs.supportedSockets",
  "specs.supportedFormFactors",
]);

export interface PartValidation {
  complete: boolean;
  /** 缺失的 [req] 字段路径（Part 层原样、specs 层带 "specs." 前缀） */
  missing: string[];
}

/** 单条校验（纯函数）：null/undefined 或（[req] 数组）空数组 → 缺失 */
export function validatePart(part: Part): PartValidation {
  const missing: string[] = [];
  const check = (path: string, v: unknown): void => {
    if (v === null || v === undefined) missing.push(path);
    else if (Array.isArray(v) && v.length === 0 && REQ_ARRAY_FIELDS.has(path)) missing.push(path);
  };
  for (const f of REQ_PART_FIELDS) check(f, (part as unknown as Record<string, unknown>)[f]);

  // 外围品类（monitor/keyboard_mouse 等）用 ExtraSpecs，无 [req] 规格字段
  const reqFields = REQ_SPEC_FIELDS[part.category as CoreCategory];
  if (reqFields) {
    const specs = part.specs as unknown as Record<string, unknown>;
    for (const f of reqFields) check(`specs.${f}`, specs[f]);
  }
  return { complete: missing.length === 0, missing };
}

export interface CatalogValidationReport {
  total: number;
  incompleteCount: number;
  /** 每条不完整条目的定位与缺失字段（全量，不截断 —— 审计用） */
  incomplete: Array<{ id: string; category: string; missing: string[] }>;
}

export interface ValidateOptions {
  /** true = 从返回的条目集中剔除不完整条目；false/省略 = 全部保留（仅标记） */
  excludeIncomplete?: boolean;
}

export interface ValidatedCatalogParts {
  parts: Part[];
  report: CatalogValidationReport;
}

/** 批量校验（纯函数）：逐条 validatePart；完整条目恒保留，不完整条目按开关剔除 */
export function validateCatalogParts(parts: Part[], options?: ValidateOptions): ValidatedCatalogParts {
  const kept: Part[] = [];
  const incomplete: CatalogValidationReport["incomplete"] = [];
  for (const p of parts) {
    const v = validatePart(p);
    if (v.complete) {
      kept.push(p);
      continue;
    }
    incomplete.push({ id: p.id, category: p.category, missing: v.missing });
    if (!options?.excludeIncomplete) kept.push(p);
  }
  return {
    parts: kept,
    report: { total: parts.length, incompleteCount: incomplete.length, incomplete },
  };
}
