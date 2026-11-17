/**
 * 从 OpenDB 全量快照生成开发测试夹具（已废弃随包用途）。
 *
 * 用法：node tools/build-profile-catalog.mjs
 *
 * 输出：
 *  - packages/core/test/fixtures/catalog-profile-test/  仅测试用（含评测/夹具引用的 SKU）
 *
 * 2026-11-16 起插件不再随包型号库；不要生成 packages/core/data/catalog。
 *
 * 选择原则见 docs/PROJECT.md §7：
 *  - 只保留能支撑判定的字段；
 *  - 按品牌优先级 + 完整度 + 年份排序；
 *  - 按「判定相关字段」去重；
 *  - 评测/夹具引用的 SKU 一律保留（测试用库）。
 */

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, "packages", "core", "data", "catalog-full");
const TEST_OUT = path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test");

const { loadCatalog } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);
const { validatePart } = await import(
  new URL("../packages/core/src/catalog/validate.ts", import.meta.url).href
);
const { BRAND_ALIASES } = await import(
  new URL("../packages/core/src/extract/brand-aliases.ts", import.meta.url).href
);
const { matchByTitle } = await import(
  new URL("../packages/core/src/extract/match.ts", import.meta.url).href
);

/** 每类测试画像的条数上限（memory/storage/cooler 只保留夹具引用项） */
const BUDGET = {
  cpu: 1000,
  motherboard: 300,
  gpu: 300,
  psu: 200,
  case: 120,
  cooler: 0,
  memory: 0,
  storage: 0,
};

/** 这些品类不随默认包；只进测试库（由 protectedIds 带入） */
const NO_SHIP = new Set(["memory", "storage", "cooler"]);

/** 判定相关字段（去重键） */
const SIGNATURE = {
  cpu: ["socket", "memoryTypes", "tdpW", "cores", "threads", "hasIgpu"],
  motherboard: ["socket", "chipset", "formFactor", "memoryType", "memorySlots", "m2Slots"],
  gpu: ["chipset", "vramGb", "lengthMm", "thicknessSlots", "powerConnectors", "tdpW"],
  psu: ["wattageW", "connectors", "lengthMm"],
  case: ["supportedFormFactors", "maxGpuLengthMm", "maxCoolerHeightMm", "radiatorSupport"],
};

const PRIORITY_BRANDS = {
  motherboard: [
    "asus", "msi", "gigabyte", "asrock", "colorful", "maxsun", "biostar", "nzxt",
  ],
  gpu: [
    "asus", "msi", "gigabyte", "galax", "zotac", "sapphire", "powercolor", "xfx",
    "pny", "palit", "gainward", "inno3d", "yeston", "maxsun", "colorful", "nvidia",
  ],
  psu: [
    "corsair", "seasonic", "cooler-master", "thermaltake", "fsp-group", "antec",
    "deepcool", "super-flower", "be-quiet", "silverstone", "gigabyte", "huntkey",
    "greatwall", "segotep", "sama",
  ],
  case: [
    "antec", "lian-li", "fractal-design", "thermaltake", "corsair", "nzxt",
    "cooler-master", "deepcool", "jonsbo", "montech", "phanteks", "inwin",
    "1stplayer", "segotep", "sama", "aigo",
  ],
};

function hasValue(v) {
  return v !== null && v !== undefined && (!Array.isArray(v) || v.length > 0);
}

function signatureOf(part) {
  const fields = SIGNATURE[part.category];
  if (!fields) return part.variantKey;
  return fields
    .map((f) => {
      const v = part.specs[f];
      if (Array.isArray(v)) return [...v].sort().join("|");
      return v === null || v === undefined ? "?" : String(v);
    })
    .join("/");
}

function brandRank(category, brandKey) {
  const list = PRIORITY_BRANDS[category] ?? [];
  const i = list.indexOf(brandKey);
  return i < 0 ? 0 : list.length - i;
}

function score(part, protectedIds) {
  if (protectedIds.has(part.id)) return 1_000_000;
  let s = 0;
  s += brandRank(part.category, part.brandKey) * 1000;
  s += validatePart(part).complete ? 500 : 0;
  s += part.releaseYear ?? 0;
  const fields = SIGNATURE[part.category] ?? [];
  s += fields.filter((f) => hasValue(part.specs[f])).length * 10;
  return s;
}

async function readJsonl(file) {
  const text = await readFile(file, "utf8");
  return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

const catalog = await loadCatalog(SRC);
const protectedIds = new Set();

// 真实配置单 fixture 里、匹配器当前无法稳定命中的 SKU（例如海盗船 TITAN 360 的
// 型号写法与库中 "iCUE LINK TITAN RX RGB LCD" 不完全一致）。它们只进测试库，
// 用于保证 T-2.5 的「真实配置单 ≥6 项可解析」回归不被画像收缩打掉。
const EXTRA_PROTECTED_IDS = ["part-cooler-corsair-icue-link-titan-rx-rgb-lcd"];
for (const id of EXTRA_PROTECTED_IDS) {
  if (catalog.byId.has(id)) protectedIds.add(id);
}

// 1) 标题评测引用的 variantKey
for (const row of await readJsonl(path.join(ROOT, "fixtures", "titles", "titles.jsonl"))) {
  if (!row.expectedVariantKey) continue;
  const p = catalog.byVariantKey.get(row.expectedVariantKey);
  if (p) protectedIds.add(p.id);
}

// 1b) 系列别名引用的 variantKey（check-aliases 会校验它在库中存在）
for (const row of await readJsonl(path.join(ROOT, "fixtures", "aliases", "series-aliases.jsonl"))) {
  if (!row.variantKey) continue;
  const p = catalog.byVariantKey.get(row.variantKey);
  if (p) protectedIds.add(p.id);
}

// 2) 配置单 fixture 引用的 partId
for (const f of await readdir(path.join(ROOT, "fixtures", "builds"))) {
  if (!f.endsWith(".json")) continue;
  const raw = JSON.parse(await readFile(path.join(ROOT, "fixtures", "builds", f), "utf8"));
  for (const it of raw.items ?? []) {
    if (it.partId && catalog.byId.has(it.partId)) protectedIds.add(it.partId);
    // 真实库路径：fixture 里的 partId 可能来自 17 条 fixture 库；
    // 这里用 rawText 在真实库上跑一次匹配，把它实际会命中的条目也保护起来。
    if (typeof it.rawText === "string" && it.rawText) {
      const m = matchByTitle(catalog, it.rawText, { category: it.category });
      if (m.partId && catalog.byId.has(m.partId)) protectedIds.add(m.partId);
    }
  }
}

// 3) 品牌别名至少保留一个代表，避免别名表变成死映射
for (const brandKey of new Set(Object.values(BRAND_ALIASES))) {
  const candidates = catalog.parts.filter((p) => p.brandKey === brandKey);
  const best = candidates.sort((a, b) => score(b, protectedIds) - score(a, protectedIds))[0];
  if (best) protectedIds.add(best.id);
}

const byCategory = new Map();
for (const p of catalog.parts) {
  const list = byCategory.get(p.category) ?? [];
  list.push(p);
  byCategory.set(p.category, list);
}

const selected = [];
const selectionReport = [];
for (const [category, all] of byCategory) {
  const budget = BUDGET[category] ?? 0;
  const candidates = all
    .filter((p) => validatePart(p).complete)
    .filter((p) => {
      // 电源：接口与长度直接决定「能不能装/能不能供电」，缺一就别进画像
      if (category === "psu") return hasValue(p.specs.connectors) && hasValue(p.specs.lengthMm);
      return true;
    })
    .sort((a, b) => score(b, protectedIds) - score(a, protectedIds));
  const chosen = [];
  const seen = new Set();
  for (const p of candidates) {
    const isProtected = protectedIds.has(p.id);
    if (NO_SHIP.has(category)) continue;
    if (!isProtected && category !== "cpu") {
      if (chosen.length >= budget) continue;
      const sig = signatureOf(p);
      if (seen.has(sig)) continue;
      seen.add(sig);
    }
    // CPU 数量本来就少，保留型号身份，不做画像去重
    if (category === "cpu") {
      chosen.push(p);
      continue;
    }
    chosen.push(p);
  }
  // 评测/夹具引用的 SKU 必须进测试库，但不一定进默认包
  for (const p of chosen) selected.push(p);
  selectionReport.push({
    category,
    available: all.length,
    selected: chosen.length,
    budget,
    protected: chosen.filter((p) => protectedIds.has(p.id)).length,
  });
}

const testSelection = new Map();
for (const p of selected) testSelection.set(p.id, p);
for (const id of protectedIds) {
  const p = catalog.byId.get(id);
  if (p) testSelection.set(id, p);
}

async function writeCatalog(dir, parts, meta) {
  await mkdir(dir, { recursive: true });
  const categories = ["cpu", "motherboard", "gpu", "memory", "storage", "psu", "cooler", "case"];
  for (const c of categories) {
    const list = parts.filter((p) => p.category === c);
    await writeFile(
      path.join(dir, `${c}.json`),
      JSON.stringify({ version: meta.version, updatedAt: meta.updatedAt, parts: list }, null, 2) + "\n",
      "utf8",
    );
  }
  await writeFile(path.join(dir, "_meta.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
}

const sourceMeta = JSON.parse(await readFile(path.join(SRC, "_meta.json"), "utf8"));
const now = new Date().toISOString();
const baseMeta = {
  version: `profile-${now.slice(0, 10)}`,
  updatedAt: now,
  source: {
    repo: sourceMeta.upstream?.repo ?? null,
    license: sourceMeta.upstream?.license ?? null,
    builtAt: sourceMeta.builtAt ?? null,
    total: catalog.parts.length,
  },
  selection: {
    budgets: BUDGET,
    rule: "protected fixtures first; complete entries only; brand priority; dedupe by compatibility signature",
  },
};

await writeCatalog(TEST_OUT, [...testSelection.values()], {
  ...baseMeta,
  kind: "test-profile-catalog",
  parts: testSelection.size,
});

console.log("selection report:");
for (const r of selectionReport.sort((a, b) => b.available - a.available)) {
  console.log(
    `${r.category.padEnd(14)} available=${String(r.available).padStart(5)} selected=${String(r.selected).padStart(4)} budget=${String(r.budget).padStart(4)} protected=${r.protected}`,
  );
}
console.log(`test profile parts: ${testSelection.size}`);
