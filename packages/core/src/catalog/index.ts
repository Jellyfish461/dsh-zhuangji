/**
 * 型号库：加载与查找（10 号契约 §9 冻结签名；20 号文档 §3.3）。
 * MVP-0 只需能加载 fixtures/catalog/minimal-01.json；
 * 不联网、不抓取、不做标题匹配（matchByTitle 属 M2）。
 */

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type {
  Build,
  BuildItem,
  Catalog,
  CoreCategory,
  Part,
  PartSpecs,
  ResolvedParts,
  SpecAuthority,
  SpecObservationInput,
  VariantKey,
} from "../model/index.ts";
import { validateCatalogParts, type ValidateOptions } from "./validate.ts";
import { AUTHORITY_ORDER, validateSpecObservations } from "./spec-observations.ts";

const CORE_CATEGORIES: readonly CoreCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];

interface CatalogFile {
  version?: string;
  updatedAt?: string;
  _note?: string;
  parts?: unknown;
}

function isCoreCategory(c: string): c is CoreCategory {
  return (CORE_CATEGORIES as readonly string[]).includes(c);
}

/**
 * 从目录加载型号库：读取目录下全部 *.json，合并 parts 并建立索引。
 *
 * ⚠️ 运行时诚实性说明：fixture 型号库中，部分 [req] 字段刻意为 null
 * （这正是要测试 CoverageGap 的场景）。类型层面 Part.specs 保持 10 号契约
 * 原样；规则层一律通过 rules/engine.ts 的 pick() 做 null 防卫，
 * CoverageGap 收集器则按原始 JSON 值判定缺失 —— 三者配合保证
 * 「数据缺字段」不会演变成误判或崩溃。
 *
 * 数据校验（T-1.4 / 契约 §1.6）：加载时逐条跑 [req] 校验；
 * 缺 [req] 的条目默认**保留但打汇总警告**（查明细用 validateCatalogParts），
 * `excludeIncomplete: true` 时剔除。两种情况都不静默通过。
 * 第二参数为可选 —— §9 冻结签名 loadCatalog(dataDir) 向后兼容。
 */
export async function loadCatalog(dataDir: string, options?: ValidateOptions): Promise<Catalog> {
  const entries = await readdir(dataDir, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => e.name)
    .sort();

  const parts: Part[] = [];
  let version = "0.0.0";
  let updatedAt = "";

  for (const name of files) {
    const full = path.join(dataDir, name);
    let raw: CatalogFile;
    try {
      raw = JSON.parse(await readFile(full, "utf8")) as CatalogFile;
    } catch (err) {
      throw new Error(
        `型号库文件解析失败：${full}（${err instanceof Error ? err.message : String(err)}）`,
        { cause: err },
      );
    }
    if (!Array.isArray(raw.parts)) continue;
    // _note 等下划线开头字段是测试元数据，不属于契约类型，加载时直接忽略。
    parts.push(...(raw.parts as Part[]));
    if (typeof raw.version === "string") version = raw.version;
    if (typeof raw.updatedAt === "string" && raw.updatedAt > updatedAt) {
      updatedAt = raw.updatedAt;
    }
  }

  const { parts: validated, report } = validateCatalogParts(parts, options);
  if (report.incompleteCount > 0) {
    const ids = report.incomplete
      .slice(0, 3)
      .map((x) => x.id)
      .join("、");
    console.warn(
      `[catalog] ${report.incompleteCount}/${report.total} 条缺少 [req] 字段` +
        `（如 ${ids}${report.incompleteCount > 3 ? " 等" : ""}）` +
        `${options?.excludeIncomplete ? "，已排除" : "，未排除；明细用 validateCatalogParts 查"}。`,
    );
  }

  const byId = new Map<string, Part>();
  const byVariantKey = new Map<VariantKey, Part>();
  for (const p of validated) {
    if (!p || typeof p.id !== "string" || !p.specs) {
      throw new Error(`型号库中存在无效条目（缺少 id 或 specs）`);
    }
    if (byId.has(p.id)) {
      throw new Error(`型号库 id 重复：${p.id}`);
    }
    if (byVariantKey.has(p.variantKey)) {
      throw new Error(`型号库 variantKey 重复：${p.variantKey}`);
    }
    byId.set(p.id, p);
    byVariantKey.set(p.variantKey, p);
  }

  return { version, updatedAt, parts: validated, byVariantKey, byId };
}

export function findByVariantKey(c: Catalog, key: VariantKey): Part | null {
  return c.byVariantKey.get(key) ?? null;
}

// 契约 §9 把 matchByTitle 列在 catalog 模块下；实现放在 extract/match.ts（三层匹配流水线），此处按契约路径转发
export {
  matchByTitle,
  normalizeTitle,
  extractFields,
  DEFAULT_THRESHOLDS,
} from "../extract/match.ts";
export type { ExtractedFields, MatchOptions, Thresholds } from "../extract/match.ts";

export { validateCatalogParts, validatePart } from "./validate.ts";
export type { CatalogValidationReport, PartValidation, ValidateOptions } from "./validate.ts";
export { containsModelText } from "./text-match.ts";

/** 按品类查找第一个已匹配的型号（规则的快捷取件入口） */
export function findFirstByCategory(c: Catalog, category: CoreCategory): Part | null {
  return c.parts.find((p) => p.category === category) ?? null;
}

/**
 * 把 Build 解析成 ResolvedParts（数据流 ③，11 号文档 §5.1）。
 * partId 为 null 或在型号库中查不到 → 该槽位为 null（绝不猜测填充）。
 */
/**
 * 为「未匹配到 SKU、但写明了关键规格」的条目构造一个**瞬时 Part**（契约 v1.7）。
 *
 * 为什么这么做：规则引擎只认 `Part`。没有这一步，`psu.wattageW: 850` 这种用户已经说出来的
 * 参数根本进不了判定（`BuildItem` 过去只有 `partId` + `rawText`）。
 *
 * 诚实性约束：
 *  - `id` 以 `declared:` 前缀标记，**不会被误当成型号库条目**；
 *  - `specs` 只含用户写明的字段，其余为 undefined（规则层 `pick()` 会当作缺失）；
 *  - `specAuthority` 把每个声明字段标为 `unknown` → H 级规则会产出 `lowAuthoritySpec`
 *    （"按你提供的参数，未核实"），而不是冒充官方数据。
 */
function declaredPartOf(
  it: BuildItem,
  index: number,
  now: string,
  observations: readonly SpecObservationInput[],
): Part | null {
  const declared = it.declared ?? {};
  if (Object.keys(declared).length === 0 && observations.length === 0) return null;

  const values: Record<string, unknown> = { ...declared };
  const specAuthority: Record<string, SpecAuthority> = {};
  for (const field of Object.keys(declared)) specAuthority[field] = "unknown";

  // 同一字段可能有多条观测（契约 T9）：
  //  · 取值 = **最高等级**的那条；
  //  · 只要来源之间取值不一致 → 记入 `specConflicts`（不论等级高低）；
  //  · H 级结论由 engine 的冲突闸拦住（T11）。
  const byField = new Map<string, SpecObservationInput[]>();
  for (const o of observations) {
    const list = byField.get(o.field) ?? [];
    list.push(o);
    byField.set(o.field, list);
  }
  const specConflicts: string[] = [];
  for (const [field, list] of byField) {
    let best = list[0];
    for (const o of list) {
      if (AUTHORITY_ORDER[o.authority] > AUTHORITY_ORDER[best.authority]) best = o;
    }
    // 🚨 冲突判据看**全部来源**（T9：S1 与 S3 取值不同也算冲突），
    // 但采用的 value 仍取最高等级那条。
    const distinct = new Set(list.map((o) => JSON.stringify(o.value)));
    if (distinct.size > 1) specConflicts.push(field);
    values[field] = best.value;
    specAuthority[field] = best.authority;
  }

  const specs = {
    kind: isCoreCategory(it.category) ? it.category : "extra",
    ...values,
  } as unknown as PartSpecs;

  // Part 级 sources：用户声明 + 各观测来源（去重）；字段级等级以 specAuthority 为准
  const sources = [
    ...(Object.keys(declared).length > 0
      ? [
          {
            sourceId: "user-declared",
            url: null,
            fetchedAt: now,
            grade: "E3" as const,
            authority: "unknown" as const,
          },
        ]
      : []),
    ...observations.map((o) => ({
      sourceId: o.sourceId,
      url: o.sourceUrl,
      fetchedAt: o.fetchedAt,
      grade: "E1" as const,
      authority: o.authority,
    })),
  ];

  return {
    id: `declared:${index}`,
    category: it.category,
    variantKey: `declared:${index}`,
    brand: "",
    brandKey: "",
    model: it.rawText,
    modelKey: "",
    aliases: [it.rawText],
    specs,
    lifecycle: "current",
    releaseYear: null,
    evidenceIds: [],
    sources,
    specAuthority,
    ...(specConflicts.length > 0 ? { specConflicts } : {}),
    updatedAt: now,
  };
}

/**
 * @param now 仅用于给「声明规格」构造瞬时 Part 时打时间戳；缺省取当前时间。
 *            显式传入可让测试与体检结果**可复现**。
 */
export function resolveParts(
  build: Build,
  catalog: Catalog,
  now: string = new Date().toISOString(),
  observations?: readonly SpecObservationInput[],
): ResolvedParts {
  // 观测先过校验：非法条目（无引用/越界/范围离谱）不得进入判定链
  const { accepted } = validateSpecObservations(build, observations);
  const byItem = new Map<number, SpecObservationInput[]>();
  for (const o of accepted) {
    const list = byItem.get(o.itemIndex) ?? [];
    list.push(o);
    byItem.set(o.itemIndex, list);
  }
  const byItemIndex: Array<Part | null> = build.items.map((it, index) => {
    if (it.partId !== null) return catalog.byId.get(it.partId) ?? null;
    return declaredPartOf(it, index, now, byItem.get(index) ?? []);
  });
  const byCategory: Partial<Record<CoreCategory, Part>> = {};
  byItemIndex.forEach((p) => {
    if (p && isCoreCategory(p.category) && byCategory[p.category] === undefined) {
      byCategory[p.category] = p;
    }
  });
  return { byItemIndex, byCategory };
}
