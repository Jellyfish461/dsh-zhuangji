/**
 * T-2.4：validateBuildInput —— LLM 产出的 Build JSON 的校验 + 规范化 + 缺口登记。
 * 验收：缺 category、型号不存在、quantity 为字符串 → 分别得到明确诊断。
 */

import { describe, expect, it } from "vitest";

import type { Catalog, Part } from "../src/model/index.ts";
import { validateBuildInput } from "../src/extract/validate-build.ts";
import { auditBuild } from "../src/report/audit.ts";
import { derivedRules } from "../src/rules/derived/index.ts";

const TS = "2026-10-13T18:00:00+08:00";

const knownPart: Part = {
  id: "part-psu-huntkey-wd750k",
  category: "psu",
  variantKey: "psu:huntkey:wd750k:750w",
  brand: "航嘉",
  brandKey: "huntkey",
  model: "WD750K 全模块 新版",
  modelKey: "wd750k",
  aliases: ["WD750K"],
  specs: { kind: "psu", wattageW: 750, efficiency: null, modular: null, lengthMm: null, connectors: null, atxVersion: null },
  lifecycle: "current",
    releaseYear: 2025,
  evidenceIds: [],
  sources: [{ sourceId: "zol", url: "https://detail.zol.com.cn/power/index1999767.shtml", fetchedAt: TS, grade: "E2", authority: "S3-aggregator" }],
  updatedAt: TS,
} as unknown as Part;

const catalog: Catalog = {
  version: "test",
  updatedAt: TS,
  parts: [knownPart],
  byId: new Map([[knownPart.id, knownPart]]),
  byVariantKey: new Map([[knownPart.variantKey, knownPart]]),
};

describe("验收用例 1：缺 category → 明确诊断，归 other 不丢项", () => {
  const { build, diagnostics } = validateBuildInput(
    { items: [{ rawText: "某电源 750W", partId: null }] },
    catalog,
    TS,
  );

  it("产出 items[0].category 的诊断", () => {
    const d = diagnostics.find((x) => x.path === "items[0].category");
    expect(d).toBeDefined();
    expect(d?.problem).toContain("缺少 category");
    expect(d?.action).toContain('"other"');
  });

  it("项被保留（不丢原文），category 为 other", () => {
    expect(build.items).toHaveLength(1);
    expect(build.items[0].category).toBe("other");
    expect(build.items[0].rawText).toBe("某电源 750W");
  });
});

describe("验收用例 2：型号不存在 → 诊断且不篡改 partId", () => {
  const staleId = "part-psu-查无此型号";
  const { build, diagnostics } = validateBuildInput(
    { items: [{ category: "psu", rawText: "某电源", partId: staleId, matchConfidence: "exact" }] },
    catalog,
    TS,
  );

  it("诊断指出 partId 不在型号库中，且说明交由报告层记 unmatchedPart", () => {
    const d = diagnostics.find((x) => x.path === "items[0].partId");
    expect(d?.problem).toContain("不在型号库中");
    expect(d?.action).toContain("unmatchedPart");
  });

  it("partId 原样保留（不置 null、不猜测替换）", () => {
    expect(build.items[0].partId).toBe(staleId);
  });

  it("交给 auditBuild 后如实记 unmatchedPart（端到端闭环）", () => {
    const report = auditBuild(build, {
      requirement: null,
      platformTable: { version: "none", platforms: {} },
      now: TS,
      catalog,
      rules: derivedRules,
      evidence: [],
      pricing: [],
    });
    const unmatched = report.projection.evidence.gaps.filter((g) => g.kind === "unmatchedPart");
    expect(unmatched.length).toBeGreaterThan(0);
    expect(report.mustClarify.length).toBeGreaterThan(0);
  });
});

describe("验收用例 3：quantity 为字符串 → 归一化并记账", () => {
  it('字符串数字 "2" → 归一为 2，且产出诊断', () => {
    const { build, diagnostics } = validateBuildInput(
      { items: [{ category: "psu", rawText: "电源", partId: knownPart.id, quantity: "2" }] },
      catalog,
      TS,
    );
    expect(build.items[0].quantity).toBe(2);
    const d = diagnostics.find((x) => x.path === "items[0].quantity");
    expect(d?.problem).toContain("字符串");
    expect(d?.action).toContain("归一为数字 2");
  });

  it('非数字字符串 "两根" → 按 1 处理并明确记账（数量不猜）', () => {
    const { build, diagnostics } = validateBuildInput(
      { items: [{ category: "memory", rawText: "内存两根", partId: null, quantity: "两根" }] },
      catalog,
      TS,
    );
    expect(build.items[0].quantity).toBe(1);
    const d = diagnostics.find((x) => x.path === "items[0].quantity");
    expect(d?.problem).toContain("非法");
    expect(d?.action).toContain("按 1 件处理");
  });
});

describe("价格与缺失语义（不猜单位、不用 0 表示缺失）", () => {
  it('价格字符串 "1999" → null（可能是「元」）+ 诊断，绝不按分解析', () => {
    const { build, diagnostics } = validateBuildInput(
      { items: [{ category: "psu", rawText: "电源", partId: knownPart.id, priceCents: "1999" }] },
      catalog,
      TS,
    );
    expect(build.items[0].priceCents).toBeNull();
    expect(diagnostics.some((d) => d.path === "items[0].priceCents")).toBe(true);
  });

  it("priceCents: 0 → null（0 不得表示缺失，也不得当作有效价格）", () => {
    const { build } = validateBuildInput(
      { items: [{ category: "psu", rawText: "电源", partId: knownPart.id, priceCents: 0 }] },
      catalog,
      TS,
    );
    expect(build.items[0].priceCents).toBeNull();
  });

  it("rawText 缺失 → 显式占位符（不用空串）并记账", () => {
    const { build, diagnostics } = validateBuildInput(
      { items: [{ category: "psu", partId: knownPart.id }] },
      catalog,
      TS,
    );
    expect(build.items[0].rawText).toContain("原文缺失");
    expect(build.items[0].rawText).not.toBe("");
    expect(diagnostics.some((d) => d.path === "items[0].rawText")).toBe(true);
  });

  it("partId 为 null 但置信度非 none → 归一为 none（契约要求）", () => {
    const { build, diagnostics } = validateBuildInput(
      { items: [{ category: "psu", rawText: "金牌电源", partId: null, matchConfidence: "exact" }] },
      catalog,
      TS,
    );
    expect(build.items[0].matchConfidence).toBe("none");
    expect(diagnostics.some((d) => d.path === "items[0].matchConfidence")).toBe(true);
  });
});

describe("顶层字段规范化", () => {
  it("合计以逐项求和为准，输入数字不一致时记账", () => {
    const { build, diagnostics } = validateBuildInput(
      {
        items: [
          { category: "psu", rawText: "电源", partId: knownPart.id, priceCents: 49900 },
          { category: "memory", rawText: "内存", partId: null, priceCents: 39900 },
        ],
        knownTotalCents: 999999,
      },
      catalog,
      TS,
    );
    expect(build.knownTotalCents).toBe(89800);
    expect(build.totalIsComplete).toBe(true);
    expect(diagnostics.some((d) => d.path === "knownTotalCents")).toBe(true);
  });

  it("完全非法的输入（字符串）→ 空配置单 + 诊断，不崩溃", () => {
    const { build, diagnostics } = validateBuildInput("这不是 JSON 对象", catalog, TS);
    expect(build.items).toHaveLength(0);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(build.budgetStatus).toBe("unknown");
  });

  it("合法的输入不产生任何诊断（无噪声）", () => {
    const { diagnostics } = validateBuildInput(
      {
        id: "build-ok",
        items: [{ category: "psu", rawText: "航嘉 WD750K", partId: knownPart.id, matchConfidence: "exact", priceCents: 49900, quantity: 1, matchCandidates: [], priceRefs: [] }],
        budgetStatus: "feasible",
        origin: { kind: "userText", rawText: null, label: null },
        createdAt: TS,
      },
      catalog,
      TS,
    );
    expect(diagnostics).toEqual([]);
  });
});

describe("契约 v1.7 · declared 规格校验", () => {
  it("合法声明值被保留（否则插件路径上声明规格永远进不了判定链）", () => {
    const { build, diagnostics } = validateBuildInput(
      {
        items: [
          {
            category: "psu",
            rawText: "金牌 400W",
            partId: null,
            declared: { wattageW: 400, efficiency: "gold" },
          },
        ],
      },
      catalog,
      TS,
    );
    expect(build.items[0].declared).toEqual({ wattageW: 400, efficiency: "gold" });
    expect(diagnostics.filter((d) => d.path.startsWith("items[0].declared"))).toEqual([]);
  });

  it("不属于该品类的键被剔除并记账（不静默丢弃）", () => {
    const { build, diagnostics } = validateBuildInput(
      {
        items: [
          {
            category: "psu",
            rawText: "金牌 400W",
            partId: null,
            declared: { wattageW: 400, vramGb: 16 },
          },
        ],
      },
      catalog,
      TS,
    );
    expect(build.items[0].declared).toEqual({ wattageW: 400 });
    const d = diagnostics.find((x) => x.path === "items[0].declared.vramGb");
    expect(d?.problem).toContain("不属于品类 psu");
  });

  it("超出合理范围的数值被剔除并记账（30mm / 3000W 这类笔误不进判定）", () => {
    const { build, diagnostics } = validateBuildInput(
      {
        items: [
          {
            category: "gpu",
            rawText: "RTX 5080",
            partId: null,
            declared: { chipset: "rtx5080", lengthMm: 30, vramGb: 16 },
          },
        ],
      },
      catalog,
      TS,
    );
    expect(build.items[0].declared).toEqual({ chipset: "rtx5080", vramGb: 16 });
    const d = diagnostics.find((x) => x.path === "items[0].declared.lengthMm");
    expect(d?.problem).toContain("超出合理范围");
  });

  it("declared 不是对象时丢弃并记账", () => {
    const { build, diagnostics } = validateBuildInput(
      { items: [{ category: "psu", rawText: "电源", partId: null, declared: ["400W"] }] },
      catalog,
      TS,
    );
    expect(build.items[0].declared).toBeUndefined();
    expect(diagnostics.some((d) => d.path === "items[0].declared")).toBe(true);
  });
});
