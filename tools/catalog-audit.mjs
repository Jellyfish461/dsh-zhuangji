/**
 * 型号库「判定可用性」审计（v0.9.1 起）。
 *
 * 用法：node tools/catalog-audit.mjs
 *
 * 目的：把"有多少条 SKU"换成"有多少条能支撑判定"。
 *  - complete：通过契约 [req] 校验；
 *  - viable：至少能支撑一条兼容性规则（按品类最小字段集）；
 *  - ready：所有关键判定字段都有值（能支撑该品类的全部检查）；
 *  - field coverage：最容易被上游缺失的关键字段覆盖率。
 *
 * 这个脚本不修改数据，只输出事实。后续 CI 可以据此设阈值（例如：
 * 默认随包目录里不允许出现 ready=0 的品类）。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { loadCatalog } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);
const { validatePart } = await import(
  new URL("../packages/core/src/catalog/validate.ts", import.meta.url).href
);

/** 至少要有的字段：少一个，该品类就连一条兼容性规则都跑不了 */
const VIABLE_FIELDS = {
  cpu: ["socket", "memoryTypes"],
  motherboard: ["socket", "memoryType", "formFactor"],
  gpu: ["chipset", "lengthMm", "tdpW"],
  memory: ["memoryType", "totalCapacityGb", "kitCount"],
  storage: ["interface", "capacityGb"],
  psu: ["wattageW"],
  cooler: ["type", "supportedSockets"],
  case: ["supportedFormFactors", "maxGpuLengthMm"],
};

/** 全部关键字段：少一个，该品类的部分检查就只能跳过 */
const READY_FIELDS = {
  cpu: ["socket", "memoryTypes", "tdpW", "cores", "threads"],
  motherboard: ["socket", "memoryType", "formFactor", "memorySlots", "m2Slots"],
  gpu: ["chipset", "vramGb", "lengthMm", "thicknessSlots", "powerConnectors", "tdpW"],
  memory: ["memoryType", "totalCapacityGb", "kitCount", "perStickGb", "speedMts", "casLatency"],
  storage: ["interface", "capacityGb", "pcieVersion"],
  psu: ["wattageW", "connectors", "lengthMm"],
  cooler: ["type", "tdpRatingW", "heightMm", "radiatorSizeMm", "supportedSockets"],
  case: ["supportedFormFactors", "maxGpuLengthMm", "maxCoolerHeightMm", "radiatorSupport"],
};

const FIELD_COVERAGE = [
  ["gpu.lengthMm", "gpu", "lengthMm"],
  ["gpu.tdpW", "gpu", "tdpW"],
  ["gpu.powerConnectors", "gpu", "powerConnectors"],
  ["psu.connectors", "psu", "connectors"],
  ["psu.lengthMm", "psu", "lengthMm"],
  ["case.maxGpuLengthMm", "case", "maxGpuLengthMm"],
  ["case.maxCoolerHeightMm", "case", "maxCoolerHeightMm"],
  ["case.radiatorSupport", "case", "radiatorSupport"],
  ["cooler.heightMm", "cooler", "heightMm"],
  ["cooler.tdpRatingW", "cooler", "tdpRatingW"],
  ["mb.m2Slots", "motherboard", "m2Slots"],
];

function hasValue(v) {
  return v !== null && v !== undefined && (!Array.isArray(v) || v.length > 0);
}

const dir = process.argv[2]
  ? path.resolve(process.cwd(), process.argv[2])
  : path.join(ROOT, "packages", "core", "data", "catalog");
const t0 = performance.now();
const catalog = await loadCatalog(dir);
const loadMs = performance.now() - t0;

const rows = new Map();
for (const p of catalog.parts) {
  const row = rows.get(p.category) ?? {
    total: 0,
    complete: 0,
    viable: 0,
    ready: 0,
    brands: new Set(),
  };
  row.total += 1;
  row.brands.add(p.brandKey);
  if (validatePart(p).complete) row.complete += 1;
  const specs = p.specs;
  const viable = VIABLE_FIELDS[p.category];
  if (viable && viable.every((f) => hasValue(specs[f]))) row.viable += 1;
  const ready = READY_FIELDS[p.category];
  if (ready && ready.every((f) => hasValue(specs[f]))) row.ready += 1;
  rows.set(p.category, row);
}

console.log(
  `型号库 ${catalog.parts.length} 条 / ${new Set(catalog.parts.map((p) => p.brandKey)).size} 品牌 / 加载 ${loadMs.toFixed(0)}ms`,
);
console.log("\n品类           总数   [req]完整  可跑规则  全字段  品牌");
for (const [cat, r] of [...rows.entries()].sort((a, b) => b[1].total - a[1].total)) {
  console.log(
    `${cat.padEnd(14)} ${String(r.total).padStart(5)} ${String(r.complete).padStart(9)} ${String(r.viable).padStart(9)} ${String(r.ready).padStart(6)} ${String(r.brands.size).padStart(4)}`,
  );
}

console.log("\n关键字段覆盖率：");
for (const [label, cat, field] of FIELD_COVERAGE) {
  const list = catalog.parts.filter((p) => p.category === cat);
  const have = list.filter((p) => hasValue(p.specs[field])).length;
  console.log(`${label.padEnd(24)} ${String(have).padStart(5)}/${list.length}`);
}
