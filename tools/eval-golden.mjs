/**
 * v1.2.0 金标准冒烟（T-7.1 的最小可用版）。
 *
 * 用法：node tools/eval-golden.mjs
 *
 * 目的：用**开发测试夹具**跑端到端（validate → reconcile → audit），断言**硬性结论精确命中**：
 *  - 期望的 H 级 ruleId 一个不少、**也不许多**（多出来的就是误报）；
 *  - 期望的 S 级（warning）同样精确。
 *
 * 为什么不用 `>= n`：24 条噪声也能通过 `>= 3`——松断言会让回归失去意义（AGENTS.md §8）。
 *
 * 覆盖 5 份配置：ZOL 真实合理配置（零硬伤）、两份真实库损坏配置（精确命中）、
 * 以及两份「没有 partId、只有用户声明值」的配置（验证分级门控）。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { loadCatalog } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);
const { validateBuildInput } = await import(
  new URL("../packages/core/src/extract/validate-build.ts", import.meta.url).href
);
const { reconcileBuildTitles } = await import(
  new URL("../packages/core/src/extract/reconcile.ts", import.meta.url).href
);
const { auditBuild } = await import(
  new URL("../packages/core/src/report/audit.ts", import.meta.url).href
);
const { derivedRules } = await import(
  new URL("../packages/core/src/rules/derived/index.ts", import.meta.url).href
);

const catalog = await loadCatalog(
  path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
);
// synthetic-broken-01 的 partId 来自 17 条 fixture 库，不在真实库里；不能混用。
const fixtureCatalog = await loadCatalog(path.join(ROOT, "fixtures", "catalog"));
const NOW = "2026-10-19T00:00:00+08:00";

function loadBuild(file) {
  const raw = JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
  const clean = { ...raw };
  for (const k of Object.keys(clean)) if (k.startsWith("_")) delete clean[k];
  return clean;
}

/** 用真实库跑一遍插件实际调用链 */
function run(build, activeCatalog = catalog, specObservations) {
  const ctx = {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: NOW,
    catalog: activeCatalog,
    rules: derivedRules,
    evidence: [],
    pricing: [],
    ...(specObservations ? { specObservations } : {}),
  };
  const { build: normalized } = validateBuildInput(build, activeCatalog, NOW);
  const { build: reconciled } = reconcileBuildTitles(normalized, activeCatalog);
  return auditBuild(reconciled, ctx);
}

const item = (category, partId, rawText, declared) => ({
  category,
  quantity: 1,
  partId,
  rawText,
  matchConfidence: partId === null ? "none" : "exact",
  matchCandidates: [],
  priceCents: null,
  priceRefs: [],
  ...(declared ? { declared } : {}),
});

const baseBuild = (items) => ({
  id: "golden-inline",
  items,
  knownTotalCents: 0,
  totalIsComplete: false,
  budgetStatus: "unknown",
  origin: { kind: "userText", rawText: null, label: null },
  createdAt: NOW,
});

const pick = (pred, what) => {
  const p = catalog.parts.find(pred);
  if (!p) throw new Error(`测试夹具里找不到 ${what}`);
  return p;
};

const cpu = pick((p) => p.variantKey === "cpu:amd:ryzen-7-9000-9800x3d", "9800X3D");
const mb = pick(
  (p) => p.variantKey === "motherboard:msi:mpg-x870e-carbon-wifi",
  "MPG X870E CARBON WIFI",
);
const gpu = pick((p) => p.variantKey === "gpu:galax:geforce-rtx-5070-ti-galax:16g", "GALAX 5070 Ti");
const casePart = pick(
  (p) =>
    p.category === "case" &&
    Array.isArray(p.specs.supportedFormFactors) &&
    p.specs.supportedFormFactors.includes("ATX") &&
    typeof p.specs.maxGpuLengthMm === "number" &&
    p.specs.maxGpuLengthMm < 400,
  "支持 ATX 且显卡限长小于 400mm 的机箱",
);

const cases = [
  {
    id: "zol-9916340（真实合理配置）",
    build: loadBuild("fixtures/builds/zol-9916340.json"),
    expect: { hard: [], soft: [] },
  },
  {
    id: "synthetic-broken-01（虚构损坏）",
    build: loadBuild("fixtures/builds/synthetic-broken-01.json"),
    catalog: fixtureCatalog,
    expect: {
      hard: [
        "cpu.mb.socket-match",
        "mem.type-match-mb",
        "gpu.case.length",
        "psu.wattage-adequate",
        "psu.connector-match",
        "cooler.case-height",
      ],
      soft: ["mem.single-channel-warning"],
    },
  },
  {
    id: "synthetic-broken-02-real（真实库损坏）",
    build: loadBuild("fixtures/builds/synthetic-broken-02-real.json"),
    expect: {
      hard: [
        "cpu.mb.socket-match",
        "mem.type-match-mb",
        "gpu.case.length",
        "psu.wattage-adequate",
        "cooler.case-height",
      ],
      soft: ["mem.single-channel-warning"],
    },
  },
  {
    // 声明值（只有用户说的 400W）→ H 级规则降级为 warning，绝不报"确定不足"
    id: "declared-psu-400w（声明值降级）",
    build: baseBuild([
      item("cpu", cpu.id, cpu.model),
      item("motherboard", mb.id, mb.model),
      item("gpu", gpu.id, gpu.model),
      item("psu", null, "金牌 400W", { wattageW: 400 }),
    ]),
    expect: { hard: [], soft: ["psu.wattage-adequate"] },
  },
  {
    // 声明长度 400mm + 真实机箱限长 → 精确规则按声明值判，但仍只是 warning
    id: "declared-gpu-400mm（声明值降级）",
    build: baseBuild([
      item("cpu", cpu.id, cpu.model),
      item("motherboard", mb.id, mb.model),
      item("case", casePart.id, casePart.model),
      item("gpu", null, "RTX 5080", { chipset: "rtx5080", lengthMm: 400 }),
    ]),
    expect: { hard: [], soft: ["gpu.case.length"] },
  },
];

let failed = 0;
console.log("=== v1.2.0 金标准冒烟 ===");
for (const c of cases) {
  const report = run(c.build, c.catalog);
  const hard = report.projection.data.violations
    .filter((v) => v.severity === "error")
    .map((v) => v.ruleId)
    .sort();
  const soft = report.projection.data.violations
    .filter((v) => v.severity === "warning")
    .map((v) => v.ruleId)
    .sort();
  const wantHard = [...c.expect.hard].sort();
  const wantSoft = [...c.expect.soft].sort();
  const okHard = JSON.stringify(hard) === JSON.stringify(wantHard);
  const okSoft = JSON.stringify(soft) === JSON.stringify(wantSoft);
  const ok = okHard && okSoft;
  if (!ok) failed += 1;
  console.log(`\n${ok ? "✅" : "❌"} ${c.id}`);
  if (!okHard) console.log(`   H 级：期望 ${JSON.stringify(wantHard)}，实际 ${JSON.stringify(hard)}`);
  if (!okSoft) console.log(`   S 级：期望 ${JSON.stringify(wantSoft)}，实际 ${JSON.stringify(soft)}`);
}

console.log(`\n${cases.length - failed}/${cases.length} 通过`);
process.exit(failed === 0 ? 0 : 1);
