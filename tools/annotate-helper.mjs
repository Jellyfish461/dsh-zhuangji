/**
 * T-2.3 标注辅助：把待标注标题与「匹配器结果 + 库中候选」并排打印，供人工核对后写入 titles.jsonl。
 *
 * 用法：node tools/annotate-helper.mjs [--category gpu] [--offset 0] [--limit 12]
 * 注意：本脚本**只辅助**，标注必须由人对照库中型号名确认（不采信匹配器输出）。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { loadCatalog, matchByTitle } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const category = arg("--category", null);
const offset = Number.parseInt(arg("--offset", "0"), 10);
const limit = Number.parseInt(arg("--limit", "12"), 10);

const catalog = await loadCatalog(
  path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
);
const rows = readFileSync(path.join(ROOT, "fixtures", "titles", "raw-harvested.jsonl"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((r) => (category ? r.category === category : true));

const slice = rows.slice(offset, offset + limit);
console.log(`[${category ?? "all"}] ${offset}..${offset + slice.length} / ${rows.length}\n`);

for (const r of slice) {
  const m = matchByTitle(catalog, r.title);
  console.log(`■ ${r.title}`);
  console.log(`   匹配器: ${m.confidence}  ${m.variantKey ?? "(拒答)"}`);
  for (const c of m.candidates.slice(0, 2)) {
    console.log(`     候选: ${c.variantKey}  ← ${c.displayName.slice(0, 60)}`);
  }
}
