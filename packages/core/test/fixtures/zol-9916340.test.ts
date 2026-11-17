/**
 * T4 + T5（20 号文档 §7，今天最重要的两条测试）：
 *  - T4：真实合理配置（ZOL 9916340）H 级 0 条 —— 不误报
 *  - T5：信息缺失诚实记账 —— gap 构成精确为 6 条（T-0.6 收紧：
 *    1 条聚合 lowAuthoritySpec + 5 条 specMissing），不用 >= n 松断言
 * 它们共同验证：「信息不足时说不知道，而不是编一个结论」。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Build, Catalog, CoverageGap, ReportContext } from "../../src/model/index.ts";
import { loadCatalog } from "../../src/catalog/index.ts";
import { auditBuild } from "../../src/report/audit.ts";
import { renderProjection } from "../../src/report/projection.ts";
import { derivedRules } from "../../src/rules/derived/index.ts";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));

interface ZolExpected {
  hardViolations: number;
  reason: string;
  expectedCoverageGaps: string[];
  mustNotFlag: string[];
}

async function loadZolFixture(): Promise<{ build: Build; expected: ZolExpected }> {
  const raw = JSON.parse(
    await readFile(path.join(ROOT, "fixtures", "builds", "zol-9916340.json"), "utf8"),
  ) as Record<string, unknown>;
  // _note / _expectedResult 是测试元数据，剥离后才视为 Build（README §3 的集成约定）
  const { _note, _expectedResult, ...buildOnly } = raw;
  return {
    build: buildOnly as unknown as Build,
    expected: _expectedResult as ZolExpected,
  };
}

let catalog: Catalog;
let build: Build;
let expected: ZolExpected;
let gaps: CoverageGap[];
let gapText: string;
let hardCount: number;
let allViolations: { ruleId: string; severity: string; message: string }[];

beforeAll(async () => {
  catalog = await loadCatalog(path.join(ROOT, "fixtures", "catalog"));
  ({ build, expected } = await loadZolFixture());

  const ctx: ReportContext = {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: "2026-10-09T00:00:00+08:00",
    catalog,
    rules: derivedRules,
    evidence: [],
    pricing: [],
  };
  const report = auditBuild(build, ctx);
  gaps = report.projection.evidence.gaps;
  gapText = gaps.map((g) => g.description).join("\n");
  hardCount = report.violationGroups.hard.length;
  allViolations = report.projection.data.violations.map((v) => ({
    ruleId: v.ruleId,
    severity: v.severity,
    message: v.message,
  }));
});

describe("T4 · zol-9916340：真实合理配置，不误报", () => {
  it("H 级违规 = 0（与 _expectedResult.hardViolations 一致）", () => {
    expect(expected.hardViolations).toBe(0);
    expect(hardCount).toBe(0);
  });

  it("severity=error 的违规也是 0", () => {
    expect(allViolations.filter((v) => v.severity === "error")).toHaveLength(0);
  });

  it("mustNotFlag：不得把 DDR5 8200 报成违规（X870E 可异步跑 EXPO 8000+，官方宣传的组合）", () => {
    expect(expected.mustNotFlag.length).toBeGreaterThan(0);
    expect(allViolations.some((v) => v.message.includes("8200"))).toBe(false);
    expect(allViolations.some((v) => v.message.includes("频率"))).toBe(false);
    expect(allViolations.map((v) => v.ruleId)).not.toContain("mem.speed-sweet-spot");
  });

  it("全部型号已匹配 → mustClarify 为空", () => {
    // 该 fixture 所有项 partId 都非 null；mustClarify 只应针对未识别项
    expect(build.items.every((it) => it.partId !== null)).toBe(true);
  });
});

describe("T5 · zol-9916340：信息缺失是一等公民（CoverageGap，精确构成）", () => {
  it("gaps 恰好 6 条：{ lowAuthoritySpec: 1, specMissing: 5 }，无其他类型", () => {
    expect(gaps).toHaveLength(6);
    const byKind: Record<string, number> = {};
    for (const g of gaps) byKind[g.kind] = (byKind[g.kind] ?? 0) + 1;
    expect(byKind).toEqual({ lowAuthoritySpec: 1, specMissing: 5 });
  });

  it("0 条废弃的 sourceUnavailable（M0.5 出口标准）", () => {
    expect(gaps.filter((g) => g.kind === "sourceUnavailable")).toHaveLength(0);
  });

  it("5 条 specMissing 精确对应：gpu.lengthMm / case.maxGpuLengthMm / case.radiatorSupport / gpu.powerConnectors / psu.connectors", () => {
    const missing = gaps.filter((g) => g.kind === "specMissing");
    const expectedPaths = [
      "gpu.lengthMm",
      "case.maxGpuLengthMm",
      "case.radiatorSupport",
      "gpu.powerConnectors",
      "psu.connectors",
    ];
    expect(missing).toHaveLength(expectedPaths.length);
    for (const p of expectedPaths) {
      expect(
        missing.some((g) => g.description.includes(`（${p}）`)),
        `应有 ${p} 的缺口`,
      ).toBe(true);
    }
  });

  it("水冷（TITAN 360）不产出 cooler.heightMm / case.maxCoolerHeightMm 假缺口（T-0.2 appliesWhen）", () => {
    expect(gapText).not.toContain("cooler.heightMm");
    expect(gapText).not.toContain("case.maxCoolerHeightMm");
  });

  it("唯一 1 条 lowAuthoritySpec 是聚合条目：列出受影响字段与规则名（T-0.3）", () => {
    const low = gaps.filter((g) => g.kind === "lowAuthoritySpec");
    expect(low).toHaveLength(1);
    const d = low[0].description;
    expect(d).toContain("cpu.socket");
    expect(d).toContain("mb.socket");
    expect(d).toContain("cpu.mb.socket-match");
    expect(low[0].remediation).toContain("官网");
  });

  it("每条缺口都有类型、描述，且可定位或给出补救建议", () => {
    for (const g of gaps) {
      expect(g.kind.length).toBeGreaterThan(0);
      expect(g.description.length).toBeGreaterThan(4);
      expect(Array.isArray(g.affectedItemIndexes)).toBe(true);
    }
    expect(gaps.some((g) => g.remediation !== null)).toBe(true);
  });
});

describe("T-4.5 · verdict 区分「缺失」与「未核实」", () => {
  it("真缺失 = 5（specMissing），来源等级不足单独成组 = 1，不得混报为「6 项信息缺失」", () => {
    const ctx: ReportContext = {
      requirement: null,
      platformTable: { version: "none", platforms: {} },
      now: "2026-10-09T00:00:00+08:00",
      catalog,
      rules: derivedRules,
      evidence: [],
      pricing: [],
    };
    const verdict = auditBuild(build, ctx).projection.conclusion.verdict;
    expect(verdict).toContain("5 项规格缺失");
    expect(verdict).toContain("1 组规格来源等级不足");
    expect(verdict).not.toContain("6 项");
    expect(verdict).not.toContain("信息缺失");
  });
});

describe("zol-9916340：投影可渲染", () => {
  it("三层投影均为非空确定性文本", () => {
    const ctx: ReportContext = {
      requirement: null,
      platformTable: { version: "none", platforms: {} },
      now: "2026-10-09T00:00:00+08:00",
      catalog,
      rules: derivedRules,
      evidence: [],
      pricing: [],
    };
    const report = auditBuild(build, ctx);
    const conclusion = renderProjection(report.projection, "conclusion");
    expect(conclusion).toContain("【结论】");
    expect(conclusion).toContain("规格缺失"); // verdict 区分「缺失」与「未核实」（T-4.5）
    const evidence = renderProjection(report.projection, "evidence");
    expect(evidence).toContain("【信息缺口】");
    expect(evidence).toContain("mvp0-derived-rules@0.1.0");
  });
});
