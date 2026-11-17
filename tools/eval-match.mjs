/**
 * T-2.3 标题匹配评测（型号识别准确率 / 误配率）。
 *
 * 用法：node tools/eval-match.mjs [--limit N]
 *
 * 数据：fixtures/titles/titles.jsonl（每行 { title, expectedVariantKey, provenance, note }）
 * 指标（任务清单 T-2.3）：
 *  - **型号识别准确率** = 正确命中的 variantKey 数 ÷ 应命中数（expected 非 null）
 *  - **误配率** = 给出 partId 但给了错型号的次数 ÷ 总条数（把 A 的价格挂到 B 上，必须 ≈ 0）
 *  - 拒答正确率 = expected null 且实际 null 的比例
 * 另输出混淆明细（失败逐条列出）与按来源（fixture/hand/harvested）的分组统计。
 *
 * ⚠️ 当前标注集是**种子集**（30+ 条，含 fixture 真实标题与我手写的市场风格标题）。
 *  T-2.3 的完整验收要求 200–500 条**真实**商品标题 —— 需从商品页/列表页采集后替换 hand 条目，
 *  本脚本的指标口径不变。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const { loadCatalog, matchByTitle } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);

const args = process.argv.slice(2);
const limitIdx = args.indexOf("--limit");
const limit = limitIdx >= 0 ? Number.parseInt(args[limitIdx + 1] ?? "0", 10) : 0;

const catalog = await loadCatalog(
  path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
);

const lines = readFileSync(path.join(ROOT, "fixtures", "titles", "titles.jsonl"), "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l.length > 0)
  .map((l) => JSON.parse(l));

const allRows = limit > 0 ? lines.slice(0, limit) : lines;
/**
 * 标注可信度分流：`verified: false` 的行**保留在数据里**（结论与证据都在 `note`），
 * 但**不计入主口径**——否则一个未经确证的标签会让「100% / 0 误配」变成口径幻觉。
 * 这与 `annotatedBy`（人工 vs 自动标注）是两件不同的事：
 *   · `annotatedBy` 说的是「谁标的」；
 *   · `verified: false` 说的是「这个标签本身有争议、尚未确证」。
 */
const unverifiedRows = allRows.filter((r) => r.verified === false);
const rows = allRows.filter((r) => r.verified !== false);

let shouldMatch = 0;
let hit = 0;
let miss = 0;
let misassigned = 0;
let shouldReject = 0;
let rejectedOk = 0;
const failures = [];
const byProvenance = new Map();
/**
 * 按**标注方式**分组：`human`（人工逐条核对）vs `rule-v1`（tools/annotate-suggest.mjs 自动提议 + 人工抽检）。
 *
 * 🚨 为什么要分开统计（R9）：自动标注与实现同源的风险更高，**必须让它的成绩单独可见**，
 *    否则「把样本泡大」就能把指标泡高。合并口径仅作参考，结论以 human 组为准。
 */
const byAnnotation = new Map();

for (const r of rows) {
  const m = matchByTitle(catalog, r.title);
  const gotVk = m.variantKey;
  const wantVk = r.expectedVariantKey;
  const prov = r.provenance ?? "unknown";
  const stats = byProvenance.get(prov) ?? { n: 0, shouldMatch: 0, hit: 0, shouldReject: 0, rejectedOk: 0 };
  stats.n += 1;
  const anno = r.annotatedBy ?? "human";
  const astats = byAnnotation.get(anno) ?? { n: 0, shouldMatch: 0, hit: 0, shouldReject: 0, rejectedOk: 0 };
  astats.n += 1;

  if (wantVk !== null) {
    shouldMatch += 1;
    stats.shouldMatch += 1;
    astats.shouldMatch += 1;
    if (gotVk === wantVk) {
      hit += 1;
      stats.hit += 1;
      astats.hit += 1;
    } else {
      miss += 1;
      if (gotVk !== null) misassigned += 1;
      failures.push({ ...r, gotVk, gotPartId: m.partId, confidence: m.confidence, kind: gotVk === null ? "未命中" : "误配" });
    }
  } else {
    shouldReject += 1;
    stats.shouldReject += 1;
    astats.shouldReject += 1;
    if (gotVk === null) {
      rejectedOk += 1;
      stats.rejectedOk += 1;
      astats.rejectedOk += 1;
    } else {
      misassigned += 1;
      failures.push({ ...r, gotVk, gotPartId: m.partId, confidence: m.confidence, kind: "误配（应拒答）" });
    }
  }
  byProvenance.set(prov, stats);
  byAnnotation.set(anno, astats);
}

const accuracy = shouldMatch === 0 ? 1 : hit / shouldMatch;
const misassignRate = rows.length === 0 ? 0 : misassigned / rows.length;
const rejectRate = shouldReject === 0 ? 1 : rejectedOk / shouldReject;

const pct = (x) => `${(x * 100).toFixed(1)}%`;
console.log("=== T-2.3 标题匹配评测 ===");
console.log(
  `样本数: ${rows.length}（应命中 ${shouldMatch}｜应拒答 ${shouldReject}）` +
    (unverifiedRows.length > 0 ? `　｜未确证未计入 ${unverifiedRows.length}` : ""),
);
console.log(`型号识别准确率: ${pct(accuracy)}  (${hit}/${shouldMatch})   [验收 ≥ 95%]`);
console.log(`误配率:         ${pct(misassignRate)}  (${misassigned}/${rows.length})        [验收 ≈ 0]`);
console.log(`拒答正确率:     ${pct(rejectRate)}  (${rejectedOk}/${shouldReject})`);
console.log("\n按来源分组:");
for (const [prov, s] of byProvenance) {
  console.log(
    `  ${prov.padEnd(10)} n=${String(s.n).padStart(2)}  命中 ${s.hit}/${s.shouldMatch}  拒答 ${s.rejectedOk}/${s.shouldReject}`,
  );
}
console.log("\n按标注方式分组（自动标注必须单独可见，R9）:");
for (const [anno, s] of byAnnotation) {
  const acc = s.shouldMatch === 0 ? 1 : s.hit / s.shouldMatch;
  console.log(
    `  ${anno.padEnd(10)} n=${String(s.n).padStart(3)}  命中 ${String(s.hit).padStart(2)}/${String(s.shouldMatch).padEnd(2)} (${(acc * 100).toFixed(1)}%)  拒答 ${s.rejectedOk}/${s.shouldReject}`,
  );
}
if (failures.length > 0) {
  console.log(`\n失败明细（${failures.length}）:`);
  for (const f of failures) {
    console.log(`  [${f.kind}] ${f.title}`);
    console.log(`      期望 ${f.expectedVariantKey ?? "(拒答)"}`);
    console.log(`      实际 ${f.gotVk ?? "(拒答)"}  confidence=${f.confidence}`);
  }
}
if (unverifiedRows.length > 0) {
  console.log(`\n未确证、未计入主口径（${unverifiedRows.length}）:`);
  for (const r of unverifiedRows) {
    console.log(`  · ${r.title}`);
    console.log(`      暂标 ${r.expectedVariantKey ?? "(拒答)"}　${r.note ?? ""}`);
  }
}
console.log("\n⚠️ 当前为种子标注集（含 hand 条目）；T-2.3 完整验收需 200–500 条真实标题。");

const ok = accuracy >= 0.95 && misassignRate <= 0.005;
process.exit(ok ? 0 : 1);
