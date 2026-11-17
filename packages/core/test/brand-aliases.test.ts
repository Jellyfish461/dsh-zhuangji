/**
 * 品牌别名表卫生（不变量测试，跑在**真实库**上）。
 *
 * 🚨 为什么需要：`brandDict()` 对不在库中的 value **静默丢弃**（`inCatalog.has(key)`）。
 * 2026-10-19 发现别名表有 24 条 value 写成带空格的形式（`lian li`），而库里的 brandKey
 * 是 `lian-li`，于是 90 次标题命中全部落空——不报错、无告警，只表现为"这些品牌匹配不上"。
 * 这份测试把"静默"变成"响亮"。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { loadCatalog } from "../src/catalog/index.ts";
import { BRAND_ALIASES, PENDING_BRAND_KEYS } from "../src/extract/brand-aliases.ts";

const ROOT = path.resolve(fileURLToPath(new URL("../../../", import.meta.url))); // repo root

let brandKeys: Set<string>;

beforeAll(async () => {
  const catalog = await loadCatalog(
    path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
  );
  brandKeys = new Set(catalog.parts.map((p) => p.brandKey));
});

describe("品牌别名表", () => {
  it("每个 value 要么在真实库中，要么显式登记为待收录", () => {
    const dead = Object.entries(BRAND_ALIASES)
      .filter(([, key]) => !brandKeys.has(key) && !PENDING_BRAND_KEYS.has(key))
      .map(([zh, key]) => `${zh} → ${key}`);
    expect(dead, `以下别名指向库中不存在的 brandKey（且未登记为待收录）：\n${dead.join("\n")}`).toEqual(
      [],
    );
  });

  it("PENDING 白名单里的条目确实不在库中（收录后应移出白名单）", () => {
    const stale = [...PENDING_BRAND_KEYS].filter((key) => brandKeys.has(key));
    expect(stale, `这些 brandKey 已进库，应从 PENDING_BRAND_KEYS 移除：${stale.join(", ")}`).toEqual(
      [],
    );
  });

  it("不出现重复的中文 key（对象字面量会静默覆盖）", () => {
    const raw = Object.keys(BRAND_ALIASES);
    expect(new Set(raw).size).toBe(raw.length);
  });

  it("中文 key 不含空格（匹配器按紧凑化处理，含空格的 key 永远命中不了）", () => {
    const spaced = Object.keys(BRAND_ALIASES).filter((k) => /\s/.test(k));
    expect(spaced).toEqual([]);
  });
});
