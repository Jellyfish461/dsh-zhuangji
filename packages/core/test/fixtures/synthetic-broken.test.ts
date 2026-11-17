/**
 * T3（20 号文档 §7）：跑 synthetic-broken-01 —— H 级 5 条、S 级 1 条，
 * ruleId 与 fixture 内 _expectedViolations 完全一致。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Build, Catalog, ReportContext } from "../../src/model/index.ts";
import { loadCatalog } from "../../src/catalog/index.ts";
import { auditBuild } from "../../src/report/audit.ts";
import { derivedRules } from "../../src/rules/derived/index.ts";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));

interface ExpectedViolation {
  ruleId: string;
  severity: "error" | "warning" | "info";
  reason: string;
}

async function loadBrokenFixture(): Promise<{ build: Build; expected: ExpectedViolation[] }> {
  const raw = JSON.parse(
    await readFile(path.join(ROOT, "fixtures", "builds", "synthetic-broken-01.json"), "utf8"),
  ) as Record<string, unknown>;
  // _note / _expectedViolations 是测试元数据，剥离后才视为 Build（README §3 的集成约定）
  const { _note, _expectedViolations, ...buildOnly } = raw;
  return {
    build: buildOnly as unknown as Build,
    expected: (_expectedViolations as ExpectedViolation[] | undefined) ?? [],
  };
}

let catalog: Catalog;
let build: Build;
let expected: ExpectedViolation[];

beforeAll(async () => {
  catalog = await loadCatalog(path.join(ROOT, "fixtures", "catalog"));
  ({ build, expected } = await loadBrokenFixture());
});

function makeCtx(): ReportContext {
  return {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: "2026-10-09T00:00:00+08:00",
    catalog,
    rules: derivedRules,
    evidence: [],
    pricing: [],
  };
}

describe("T3 · synthetic-broken-01：规则精确命中", () => {
  it("期望清单本身应是 6 error + 1 warning（fixture 自洽性）", () => {
    expect(expected.filter((e) => e.severity === "error")).toHaveLength(6);
    expect(expected.filter((e) => e.severity === "warning")).toHaveLength(1);
  });

  it("H 级 6 条、S 级 1 条，ruleId 集合与 _expectedViolations 完全一致", () => {
    const report = auditBuild(build, makeCtx());
    const hard = report.violationGroups.hard;
    const soft = [...report.violationGroups.risk, ...report.violationGroups.shortcoming];

    expect(hard).toHaveLength(6);
    expect(soft).toHaveLength(1);
    expect(hard.every((v) => v.severity === "error")).toBe(true);
    expect(soft.every((v) => v.severity === "warning")).toBe(true);

    const actual = new Map([...hard, ...soft].map((v) => [v.ruleId, v]));
    expect(actual.size).toBe(7);
    expect([...actual.keys()].sort()).toEqual([...expected.map((e) => e.ruleId)].sort());

    for (const exp of expected) {
      const v = actual.get(exp.ruleId);
      expect(v, `规则 ${exp.ruleId} 应命中`).toBeDefined();
      expect(v?.severity).toBe(exp.severity);
      expect(v?.message.length).toBeGreaterThan(0);
      expect(v?.advice.length).toBeGreaterThan(0);
    }
  });

  it("违规按 severity 排序且都能定位到具体条目", () => {
    const report = auditBuild(build, makeCtx());
    const vs = report.projection.data.violations;
    const rank = (s: string): number => ({ error: 0, warning: 1, info: 2 })[s] ?? 9;
    const ranks = vs.map((v) => rank(v.severity));
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    for (const v of vs) {
      expect(v.subjectItemIndexes.length).toBeGreaterThan(0);
    }
  });

  it("T-4.5：真缺失 = 0（该配置字段齐全），只有「来源等级不足」1 组，不得报成「1 项信息缺失」", () => {
    const verdict = auditBuild(build, makeCtx()).projection.conclusion.verdict;
    expect(verdict).toContain("发现 6 处硬伤");
    expect(verdict).toContain("1 组规格来源等级不足");
    expect(verdict).not.toContain("规格缺失"); // 0 条 specMissing
    expect(verdict).not.toContain("信息缺失");
  });
});
