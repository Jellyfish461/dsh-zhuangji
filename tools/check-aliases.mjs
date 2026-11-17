/**
 * 中文别名数据校验（配合 `fixtures/aliases/README.md`）。
 *
 * 用法：node tools/check-aliases.mjs
 *
 * 校验 `fixtures/aliases/brand-aliases.jsonl` 与 `series-aliases.jsonl`：
 *   ① JSON 每行可解析；② 字段齐全且非空；③ `brandKey` / `variantKey` 存在于开发测试夹具；
 *   ④ `sourceUrl` 是 http(s) 且**不是搜索页**；⑤ `accessedAt` 是 YYYY-MM-DD；
 *   ⑥ `authority` 在允许集合内；⑦ 同一 `zh` + target 不重复。
 *
 * 为什么要有它：别名一旦写错，匹配器会把 A 的规格/价格挂到 B 上（P1/P3）。
 * 让研究方在交付前自检，比事后在评测里发现便宜得多。
 *
 * 两个文件都可以暂不存在（还没开始研究时）——存在才校验。
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { loadCatalog } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);

const catalog = await loadCatalog(
  path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
);
const brandKeys = new Set(catalog.parts.map((p) => p.brandKey));
const variantKeys = new Set(catalog.parts.map((p) => p.variantKey));

/** 搜索页不能作为来源（无法复核具体结论） */
const SEARCH_HOST_RE =
  /(^|\.)(bing\.com|google\.[a-z.]+|baidu\.com|sogou\.com|so\.com|sm\.cn|search\.jd\.com)\//i;
const AUTHORITIES = new Set(["S1-official", "S2-curated", "S3-aggregator"]);

const errors = [];
const warnings = [];
let checked = 0;

function fail(file, line, msg) {
  errors.push(`${file}:${line}  ${msg}`);
}

/**
 * @param {string} file 相对路径
 * @param {"brand"|"series"} kind
 */
function check(file, kind) {
  const abs = path.join(ROOT, file);
  if (!existsSync(abs)) {
    warnings.push(`${file} 尚未创建（研究未开始时属正常）`);
    return;
  }
  const lines = readFileSync(abs, "utf8").split("\n");
  const seen = new Map();
  lines.forEach((raw, i) => {
    const line = i + 1;
    if (raw.trim() === "") return;
    let row;
    try {
      row = JSON.parse(raw);
    } catch (e) {
      fail(file, line, `JSON 解析失败：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    checked += 1;

    for (const key of ["zh", "sourceUrl", "sourceQuote", "accessedAt", "authority"]) {
      if (typeof row[key] !== "string" || row[key].trim() === "") {
        fail(file, line, `缺少或为空的字段：${key}`);
      }
    }

    const targetField = kind === "brand" ? "brandKey" : "variantKey";
    const target = row[targetField];
    if (typeof target !== "string" || target.trim() === "") {
      fail(file, line, `缺少或为空的字段：${targetField}`);
    } else {
      const known = kind === "brand" ? brandKeys : variantKeys;
      if (!known.has(target)) {
        fail(file, line, `${targetField} 不在测试夹具中：${target}`);
      }
    }

    if (typeof row.sourceUrl === "string") {
      if (!/^https?:\/\//i.test(row.sourceUrl)) {
        fail(file, line, `sourceUrl 必须是 http(s)：${row.sourceUrl}`);
      } else if (SEARCH_HOST_RE.test(row.sourceUrl.replace(/^https?:\/\//i, ""))) {
        fail(file, line, `sourceUrl 不能是搜索结果页：${row.sourceUrl}`);
      }
    }

    if (typeof row.accessedAt === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(row.accessedAt)) {
      fail(file, line, `accessedAt 必须是 YYYY-MM-DD：${row.accessedAt}`);
    }

    if (typeof row.authority === "string" && !AUTHORITIES.has(row.authority)) {
      fail(file, line, `authority 只能是 ${[...AUTHORITIES].join(" / ")}：${row.authority}`);
    }

    const dedupeKey = `${row.zh}→${target}`;
    if (seen.has(dedupeKey)) {
      fail(file, line, `重复条目（首次出现在第 ${seen.get(dedupeKey)} 行）：${dedupeKey}`);
    } else {
      seen.set(dedupeKey, line);
    }
  });
}

check("fixtures/aliases/brand-aliases.jsonl", "brand");
check("fixtures/aliases/series-aliases.jsonl", "series");

for (const w of warnings) console.log(`[提示] ${w}`);
console.log(`\n已校验 ${checked} 条别名记录；测试夹具：${brandKeys.size} 个品牌 / ${variantKeys.size} 个 SKU`);

if (errors.length > 0) {
  console.error(`\n❌ ${errors.length} 处问题：`);
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log("✅ 别名数据校验通过");
