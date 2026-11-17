/**
 * F3 体检（auditBuild）单元测试 —— 20 号文档 §7 T6：
 * 构造 BuildItem（partId: null、rawText:「金牌电源」）→ 必须产出 mustClarify 且 askSeller 非空。
 */

import { describe, expect, it } from "vitest";

import type { Build, BuildItem, Catalog, ReportContext } from "../src/model/index.ts";
import { auditBuild } from "../src/report/audit.ts";
import { renderProjection } from "../src/report/projection.ts";
import { derivedRules } from "../src/rules/derived/index.ts";

const TS = "2026-10-09T00:00:00+08:00";

const psuNoModel: BuildItem = {
  category: "psu",
  quantity: 1,
  partId: null,
  rawText: "金牌电源",
  matchConfidence: "none",
  matchCandidates: [],
  priceCents: null,
  priceRefs: [],
};

const build: Build = {
  id: "build-t6",
  items: [psuNoModel],
  knownTotalCents: 0,
  totalIsComplete: false,
  budgetStatus: "unknown",
  origin: { kind: "userManual", rawText: null, label: "T6 合成" },
  createdAt: TS,
};

const emptyCatalog: Catalog = {
  version: "test",
  updatedAt: TS,
  parts: [],
  byId: new Map(),
  byVariantKey: new Map(),
};

const ctx: ReportContext = {
  requirement: null,
  platformTable: { version: "none", platforms: {} },
  now: TS,
  catalog: emptyCatalog,
  rules: derivedRules,
  evidence: [],
  pricing: [],
};

describe("T6：未写型号的项必须产出 mustClarify", () => {
  const report = auditBuild(build, ctx);

  it("mustClarify 恰好 1 条，定位到该项", () => {
    expect(report.mustClarify).toHaveLength(1);
    const mc = report.mustClarify[0];
    expect(mc.itemIndex).toBe(0);
    expect(mc.rawText).toBe("金牌电源");
    expect(mc.reason).toContain("金牌电源");
  });

  it("askSeller 非空且是面向卖家的话术（含品牌/型号）", () => {
    const ask = report.mustClarify[0].askSeller;
    expect(ask.length).toBeGreaterThan(0);
    expect(ask).toContain("品牌");
    expect(ask).toContain("型号");
  });

  it("同时产出 unmatchedPart 的 CoverageGap（不静默跳过）", () => {
    const kinds = report.projection.evidence.gaps.map((g) => g.kind);
    expect(kinds).toContain("unmatchedPart");
  });

  it("单一未知电源不产生硬伤（无法判定 ≠ 违规）", () => {
    expect(report.violationGroups.hard).toHaveLength(0);
  });
});

describe("P5：partId 存在但无法核实，不得静默当作「已识别」", () => {
  const buildStaleId: Build = {
    ...build,
    id: "build-stale-id",
    items: [
      {
        ...psuNoModel,
        partId: "part-psu-已经下架的型号",
        matchConfidence: "exact",
        rawText: "某电源",
      },
    ],
  };
  const report = auditBuild(buildStaleId, ctx);

  it("mustClarify 指出 partId 无法核实（而不是当作已识别跳过）", () => {
    expect(report.mustClarify).toHaveLength(1);
    expect(report.mustClarify[0].reason).toContain("无法核实（插件不随包型号库）");
    expect(report.mustClarify[0].reason).toContain("part-psu-已经下架的型号");
  });

  it("CoverageGap 记 unmatchedPart 且说明原因", () => {
    const unmatched = report.projection.evidence.gaps.filter((g) => g.kind === "unmatchedPart");
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0].description).toContain("无法核实（插件不随包型号库）");
  });

  it("同理不产生硬伤（无法核实 ≠ 违规）", () => {
    expect(report.violationGroups.hard).toHaveLength(0);
  });
});

describe("auditBuild 组装完整性", () => {
  const report = auditBuild(build, ctx);

  it("三层投影结构完整", () => {
    expect(report.projection.conclusion.verdict.length).toBeGreaterThan(0);
    expect(Array.isArray(report.projection.data.items)).toBe(true);
    expect(report.projection.evidence.gaps.length).toBeGreaterThan(0);
    expect(report.projection.evidence.rulesVersion).toBe("mvp0-derived-rules@0.1.0");
  });

  it("mustClarify 的话术汇入 questionsForSeller", () => {
    expect(report.projection.conclusion.questionsForSeller).toEqual(
      report.mustClarify.map((m) => m.askSeller),
    );
  });

  it("renderProjection 三层均为确定性文本", () => {
    const c = renderProjection(report.projection, "conclusion");
    const d = renderProjection(report.projection, "data");
    const e = renderProjection(report.projection, "evidence");
    expect(c).toContain("【结论】");
    expect(c).toContain("覆盖不足"); // conclusion 层点出「这不能当作没问题」
    expect(c).toContain("不能当作");
    expect(d).toContain("[psu]");
    expect(d).toContain("金牌电源"); // 未匹配项在 data 层以 rawText 呈现（P5：原文永远保留）
    expect(e).toContain("unmatchedPart");
    expect(renderProjection(report.projection, "conclusion")).toBe(c); // 纯函数，可重复渲染
  });
});
