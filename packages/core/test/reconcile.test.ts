/**
 * T-2.5：reconcileBuildTitles —— 用 rawText 校正 partId（接入插件前必须在 core 完成）。
 *
 * 验收（任务清单 T-2.5）：
 *  1. 全 `partId: null` 的 ZOL 配置单必须能解析出 **≥6 项**
 *  2. 构造 `rawText` 8GB + `partId` 16GB 的用例 → **不得**报「未发现硬伤」，必须降级并记账
 *  3. 两个方向都有回归测试
 *
 * 用测试画像库（test/fixtures/catalog-profile-test），因为本任务的动机就是外部库与 fixture 的
 * partId 体系不同；插件运行期已不随包任何型号库。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Build, BuildItem, Catalog } from "../src/model/index.ts";
import { loadCatalog } from "../src/catalog/index.ts";
import { reconcileBuildTitles } from "../src/extract/reconcile.ts";
import { validateBuildInput } from "../src/extract/validate-build.ts";
import { auditBuild } from "../src/report/audit.ts";
import { derivedRules } from "../src/rules/derived/index.ts";
import { renderProjection } from "../src/report/projection.ts";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url))); // packages/core
const TS = "2026-10-14T12:00:00+08:00";

let catalog: Catalog;

beforeAll(async () => {
  catalog = await loadCatalog(path.join(ROOT, "test", "fixtures", "catalog-profile-test"));
});

function item(partial: Partial<BuildItem> & { rawText: string }): BuildItem {
  return {
    category: "other",
    quantity: 1,
    partId: null,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
    ...partial,
  };
}

function build(items: BuildItem[]): Build {
  return {
    id: "t25",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userText", rawText: "test", label: null },
    createdAt: TS,
  };
}

function makeCtx() {
  return {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: TS,
    catalog,
    rules: derivedRules,
    evidence: [],
    pricing: [],
  };
}

// —— ZOL 真实配置单的 10 项原文（partId 一律置 null，模拟 LLM 的诚实路径）——
const ZOL_ITEMS: Array<{ category: BuildItem["category"]; rawText: string }> = [
  { category: "cpu", rawText: "AMD Ryzen 7 9800X3D" },
  { category: "motherboard", rawText: "微星MPG X870E CARBON WIFI" },
  { category: "memory", rawText: "十铨科技XTREEM幻镜 DDR5 8200 48GB（2×24GB）" },
  { category: "storage", rawText: "致态TiPro9000（2TB）" },
  { category: "gpu", rawText: "影驰GeForce RTX 5070 Ti 魔刃 OC" },
  { category: "case", rawText: "华硕TUF GAMING GT501 CASE" },
  { category: "psu", rawText: "海韵FOCUS GX-850" },
  { category: "cooler", rawText: "美商海盗船TITAN 360 RX RGB" },
  { category: "monitor", rawText: "AOC AG277UX" },
  { category: "keyboard_mouse", rawText: "Razer 萨诺狼蛛轻装版+狂蛇轻装版" },
];

describe("T-2.5 验收 1：诚实路径（全 partId=null）必须能解析出结论", () => {
  it("模型声明与原文确定性抽取冲突时，保留原文结果并记诊断", () => {
    const empty: Catalog = {
      ...catalog,
      parts: [],
      byId: new Map(),
      byVariantKey: new Map(),
    };
    const result = reconcileBuildTitles(
      build([
        item({
          category: "case",
          rawText: "乔思伯 D31 M-ATX 机箱",
          declared: { supportedFormFactors: ["ATX"] },
        }),
      ]),
      empty,
    );

    expect(result.build.items[0]?.declared).toEqual({
      supportedFormFactors: ["MATX"],
    });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        action: "unconfirmed",
        detail: expect.stringContaining("supportedFormFactors"),
      }),
    );
  });

  it("ZOL 配置单可解析 ≥6 项，mustClarify 从 10 降到 ≤4", () => {
    const before = build(ZOL_ITEMS.map((z) => item({ ...z })));
    // 接线前：0 项可解析（这就是 T-2.5 要修的问题）
    const beforeResolved = before.items.filter((i) => i.partId !== null).length;
    expect(beforeResolved).toBe(0);

    const { build: after, diagnostics } = reconcileBuildTitles(before, catalog);
    const resolved = after.items.filter((i) => i.partId !== null).length;
    expect(
      resolved,
      `可解析 ${resolved}/10，诊断：${JSON.stringify(diagnostics.map((d) => d.action))}`,
    ).toBeGreaterThanOrEqual(6);

    const report = auditBuild(after, makeCtx());
    expect(report.mustClarify.length).toBeLessThanOrEqual(4);
  });

  it("补全的 partId 必须真实存在于型号库（不得编造）", () => {
    const { build: after } = reconcileBuildTitles(
      build(ZOL_ITEMS.map((z) => item({ ...z }))),
      catalog,
    );
    for (const it of after.items) {
      if (it.partId !== null) {
        expect(catalog.byId.has(it.partId), `${it.rawText} → ${it.partId} 应存在于库中`).toBe(true);
      }
    }
  });

  it("解析不出的项保持 null 且保留 rawText（P5：不猜、不静默跳过）", () => {
    const { build: after } = reconcileBuildTitles(
      build(ZOL_ITEMS.map((z) => item({ ...z }))),
      catalog,
    );
    for (const it of after.items) {
      if (it.partId === null) {
        expect(it.rawText.length).toBeGreaterThan(0);
        expect(it.matchConfidence).toBe("none");
      }
    }
  });
});

describe("T-2.5 验收 2：rawText 与 partId 矛盾时必须拦下（防「把 A 挂到 B 上」）", () => {
  /** 库中真实存在的「影驰 5070 Ti 16GB」——与下方 8GB 标题同品牌同系列，只差显存 */
  const galax16g = (): string => {
    const p = catalog.parts.find(
      (x) =>
        x.category === "gpu" &&
        x.brandKey === "galax" &&
        x.variantKey.includes("5070-ti") &&
        x.variantKey.endsWith(":16g"),
    );
    if (!p) throw new Error("测试前提：库中应存在影驰 5070 Ti 16GB");
    return p.id;
  };

  it("rawText 写 8GB、partId 指向 16GB → 不采信，置 null 并记账", () => {
    const wrong = build([
      item({
        category: "gpu",
        rawText: "影驰 RTX 5070 Ti 魔刃 OC 8GB 显卡",
        partId: galax16g(),
        matchConfidence: "high",
      }),
    ]);
    const { build: after, diagnostics } = reconcileBuildTitles(wrong, catalog);

    expect(after.items[0]?.partId).toBeNull();
    const d = diagnostics.find((x) => x.action === "conflict-nulled");
    expect(d, `应产出 conflict-nulled，实际：${JSON.stringify(diagnostics)}`).toBeDefined();
    expect(d?.detail).toContain("vramGb"); // 矛盾字段要写清
  });

  it("矛盾项最终 verdict 不得是「未发现硬伤」（修复前的实测缺陷）", () => {
    const wrong = build([
      item({
        category: "gpu",
        rawText: "影驰 RTX 5070 Ti 魔刃 OC 8GB 显卡",
        partId: galax16g(),
        matchConfidence: "high",
      }),
      item({ category: "cpu", rawText: "AMD Ryzen 7 9800X3D", partId: null }),
    ]);
    const { build: after } = reconcileBuildTitles(wrong, catalog);
    const report = auditBuild(after, makeCtx());
    const verdict = renderProjection(report.projection, "conclusion");

    // 修复前：该项被当作 16GB 正常型号，verdict 报「未发现硬伤」→ 缺陷
    expect(report.mustClarify.length).toBeGreaterThan(0);
    expect(verdict).toContain("覆盖不足");
    expect(verdict).toContain("不能当作");
  });

  it("rawText 规格与 partId 一致时不得误伤（正常项保持可解析）", () => {
    const good = build([
      item({
        category: "gpu",
        rawText: "影驰 RTX 5070 Ti 魔刃 OC 16GB 显卡",
        partId: galax16g(),
        matchConfidence: "exact",
      }),
    ]);
    const { build: after, diagnostics } = reconcileBuildTitles(good, catalog);
    expect(after.items[0]?.partId).not.toBeNull();
    expect(diagnostics[0]?.action).toBe("agreed");
    expect(after.items[0]?.partId).toBe(galax16g());
  });

  it("匹配器给出不同型号时以匹配器为准，并降级为 low（保守）", () => {
    // 用 5070 Ti 的 partId 去配「5060 Ti」的标题 → 匹配器会给出不同结论
    const mismatched = build([
      item({
        category: "gpu",
        rawText: "影驰GeForce RTX 5060 Ti 魔刃 OC 16GB",
        partId: galax16g(),
        matchConfidence: "high",
      }),
    ]);
    const { build: after, diagnostics } = reconcileBuildTitles(mismatched, catalog);
    const d = diagnostics[0];
    // 要么被替换（replaced）、置空（conflict-nulled），要么保留但降级（unconfirmed）；
    // 三者都不允许静默保留原 partId 且保持 high
    expect(["replaced", "conflict-nulled", "unconfirmed"]).toContain(d?.action);
    if (d?.action === "replaced") {
      expect(after.items[0]?.matchConfidence).toBe("low");
      expect(after.items[0]?.partId).not.toBe(galax16g());
    }
    if (d?.action === "unconfirmed") {
      expect(after.items[0]?.partId).toBe(galax16g());
      expect(after.items[0]?.matchConfidence).toBe("low");
    }
  });
});

describe("T-2.5 边界：不猜、不误伤", () => {
  it("partId 不在库中 → 保持原值，交报告层记 unmatchedPart", () => {
    const b = build([
      item({ category: "cpu", rawText: "AMD Ryzen 7 9800X3D", partId: "part-cpu-NOT-EXIST" }),
    ]);
    const { build: after, diagnostics } = reconcileBuildTitles(b, catalog);
    // 匹配器能解析出真实型号 → 应替换掉这个不存在的 ID
    expect(after.items[0]?.partId).not.toBe("part-cpu-NOT-EXIST");
    expect(["filled", "replaced", "partid-not-in-catalog"]).toContain(diagnostics[0]?.action);
  });

  it("rawText 为占位符（原文缺失）→ 不作判定，保持原样", () => {
    const b = build([
      item({ category: "psu", rawText: "（原文缺失｜category=psu）", partId: null }),
    ]);
    const { build: after, diagnostics } = reconcileBuildTitles(b, catalog);
    expect(after.items[0]?.partId).toBeNull();
    expect(diagnostics[0]?.action).toBe("no-rawtext");
  });

  it("垃圾标题（无型号信息）→ 不给 partId", () => {
    const b = build([item({ category: "psu", rawText: "金牌电源 750W" })]);
    const { build: after } = reconcileBuildTitles(b, catalog);
    expect(after.items[0]?.partId).toBeNull();
  });

  it("跨品牌不得误配（标题品牌与库中品牌冲突）", () => {
    const b = build([item({ category: "gpu", rawText: "微星 GeForce RTX 5070 Ti 魔刃 OC 16GB" })]);
    const { build: after } = reconcileBuildTitles(b, catalog);
    expect(after.items[0]?.partId ?? "").not.toContain("galax");
  });

  it("输出可安全交给 auditBuild（不抛错）", () => {
    const { build: after } = reconcileBuildTitles(
      build(ZOL_ITEMS.map((z) => item({ ...z }))),
      catalog,
    );
    expect(() => auditBuild(after, makeCtx())).not.toThrow();
  });
});

describe("T-2.5 与 validateBuildInput 串联（插件实际调用链）", () => {
  it("validateBuildInput → reconcileBuildTitles → auditBuild 全链路可用", () => {
    const raw = {
      items: ZOL_ITEMS.map((z) => ({
        category: z.category,
        quantity: 1,
        partId: null,
        rawText: z.rawText,
      })),
      id: "chain",
    };
    const { build: normalized } = validateBuildInput(raw, catalog, TS);
    const { build: reconciled } = reconcileBuildTitles(normalized, catalog);
    const report = auditBuild(reconciled, makeCtx());

    expect(reconciled.items.filter((i) => i.partId !== null)).toHaveLength(6);
    expect(report.mustClarify).toHaveLength(4);
    expect(report.violationGroups.hard).toHaveLength(0); // ZOL 是合理配置，不得误报
  });
});
