/**
 * T-2.3 回归（严格门槛）。
 *
 * 门槛分两层，因为两类样本的证据强度不同：
 *  - **种子集**（fixture 真实配置单 + 人工撰写并逐条核对）：硬门槛 ≥95% 命中、0 误配
 *  - **采集集**（ZOL 列表页真实标题）：由 `node tools/eval-match.mjs` 报告并据此判定
 *    （当前尚未达标的差距见该脚本输出与 docs；本测试只锁"不得回归"的硬不变量）
 *
 * 另有若干硬不变量（来自实测踩坑，见 docs/PROJECT.md §5 与提交记录）：
 * 契约 §2.2 —— 不同 variantKey 绝不混为一谈。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Catalog } from "../src/model/index.ts";
import { loadCatalog, matchByTitle } from "../src/catalog/index.ts";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url))); // packages/core

interface Annotated {
  title: string;
  expectedVariantKey: string | null;
  provenance: string;
  note: string;
}

let catalog: Catalog;
let rows: Annotated[];

beforeAll(async () => {
  catalog = await loadCatalog(path.join(ROOT, "test", "fixtures", "catalog-profile-test"));
  rows = readFileSync(path.join(ROOT, "..", "..", "fixtures", "titles", "titles.jsonl"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as Annotated);
});

const seed = (): Annotated[] => rows.filter((r) => r.provenance === "fixture" || r.provenance === "hand");

describe("种子集（人工逐条核对）硬门槛", () => {
  it("型号识别准确率 ≥ 95%", () => {
    const shouldMatch = seed().filter((r) => r.expectedVariantKey !== null);
    const hits = shouldMatch.filter((r) => matchByTitle(catalog, r.title).variantKey === r.expectedVariantKey);
    expect(hits.length, `命中 ${hits.length}/${shouldMatch.length}`).toBe(shouldMatch.length);
    expect(shouldMatch).toHaveLength(22);
  });

  it("误配率 = 0", () => {
    const wrong = seed().filter((r) => {
      const got = matchByTitle(catalog, r.title).variantKey;
      return got !== null && got !== r.expectedVariantKey;
    });
    expect(wrong.map((w) => w.title)).toEqual([]);
  });

  it("应拒答样本不得给出 partId", () => {
    const bad = seed()
      .filter((r) => r.expectedVariantKey === null)
      .filter((r) => matchByTitle(catalog, r.title).partId !== null);
    expect(bad.map((b) => b.title)).toEqual([]);
  });
});

describe("硬不变量（实测踩坑固化）", () => {
  it("显存不同即不同 SKU：8GB 标题不得命中 16GB 型号", () => {
    const m = matchByTitle(catalog, "影驰 RTX 5070 Ti 魔刃 OC 8GB 显卡");
    expect(m.variantKey === null || !m.variantKey.includes(":16g")).toBe(true);
  });

  it("Ti 后缀是不同芯片：'RTX 5060' 不得命中 'RTX 5060 Ti'", () => {
    const m = matchByTitle(catalog, "微星GeForce RTX 5060 8G GAMING");
    if (m.variantKey !== null) expect(m.variantKey).not.toContain("5060-ti");
  });

  it("家族级垃圾条目不得被匹配（曾把 Ryzen 5 5600 匹配到 amd-ryzen-5）", () => {
    const m = matchByTitle(catalog, "AMD Ryzen 5 5600");
    expect(m.variantKey).not.toBe("cpu:amd:amd-ryzen-5");
  });

  it("跨品牌不得误配", () => {
    const m = matchByTitle(catalog, "微星 GeForce RTX 5070 Ti 魔刃 OC 16GB");
    expect(m.variantKey ?? "").not.toContain("galax");
  });
});
