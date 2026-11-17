/**
 * T-4.4 重跑（真实库）：M4 端到端验收。
 *
 * ## 为什么需要这个文件
 *
 * 原 T-4.4 验收（2026-10-12）用的是 `fixtures/catalog/minimal-01.json`（17 条 fixture 库），
 * 次日型号库换成真实库（12644 条）后 **partId 体系完全改变**，验收从未重跑（见 exec/21 §2.1 C1）。
 *
 * 实测：原 `synthetic-broken-01.json` 的 partId 在真实库中 **0/8 存在**，
 * 且其部分 rawText（"额定 500W 电源"、"中塔机箱"）本就无型号信息 → **违规路径在真实库下不可复现**。
 * 故另造 `fixtures/builds/synthetic-broken-02-real.json`，用**真实库中确实存在**的型号构造同类违规。
 *
 * 本测试锁定两件事：
 *  1. 违规路径在真实库下仍能精确命中（无漏、无多）
 *  2. 合理配置在真实库下仍零误报
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Build, Catalog, ReportContext } from "../../src/model/index.ts";
import { loadCatalog } from "../../src/catalog/index.ts";
import { reconcileBuildTitles } from "../../src/extract/reconcile.ts";
import { validateBuildInput } from "../../src/extract/validate-build.ts";
import { auditBuild } from "../../src/report/audit.ts";
import { derivedRules } from "../../src/rules/derived/index.ts";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const TS = "2026-10-14T12:00:00+08:00";

interface ExpectedViolation {
  ruleId: string;
  severity: "error" | "warning" | "info";
  reason: string;
}

let catalog: Catalog;

beforeAll(async () => {
  // 🚨 测试画像库：包含全量库里被评测/夹具引用的 SKU（含 memory/storage），
  // 默认随包库是它的子集（不含 memory/storage/cooler）。
  catalog = await loadCatalog(
    path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
  );
});

function makeCtx(): ReportContext {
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

function loadRealBroken(): { build: Build; expected: ExpectedViolation[] } {
  const raw = JSON.parse(
    readFileSync(path.join(ROOT, "fixtures", "builds", "synthetic-broken-02-real.json"), "utf8"),
  ) as Record<string, unknown>;
  const { _note, _expectedViolations, ...buildOnly } = raw;
  return {
    build: buildOnly as unknown as Build,
    expected: (_expectedViolations as ExpectedViolation[] | undefined) ?? [],
  };
}

describe("T-4.4 真实库 · 违规路径精确命中", () => {
  it("fixture 自洽性：期望 5 error + 1 warning", () => {
    const { expected } = loadRealBroken();
    expect(expected.filter((e) => e.severity === "error")).toHaveLength(5);
    expect(expected.filter((e) => e.severity === "warning")).toHaveLength(1);
  });

  it("fixture 的 partId 必须全部真实存在于库中（否则本测试无效）", () => {
    const { build } = loadRealBroken();
    for (const it of build.items) {
      expect(catalog.byId.has(it.partId ?? ""), `${it.rawText} → ${it.partId} 应在真实库中`).toBe(true);
    }
  });

  it("5 处硬伤 + 1 处软性隐患全部命中，且无多余", () => {
    const { build, expected } = loadRealBroken();
    const report = auditBuild(build, makeCtx());
    const actual = new Set(
      [...report.violationGroups.hard, ...report.violationGroups.risk, ...report.violationGroups.shortcoming].map(
        (v) => v.ruleId,
      ),
    );
    const want = new Set(expected.map((e) => e.ruleId));

    expect([...want].filter((r) => !actual.has(r)), "漏命中").toEqual([]);
    expect([...actual].filter((r) => !want.has(r)), "多命中").toEqual([]);
    expect(report.violationGroups.hard).toHaveLength(5);
  });

  it("partId 齐全时不得产出 mustClarify（型号已识别）", () => {
    const { build } = loadRealBroken();
    expect(auditBuild(build, makeCtx()).mustClarify).toHaveLength(0);
  });
});

describe("T-4.4 真实库 · 合理配置零误报", () => {
  it("ZOL 配置单（诚实路径：全 partId=null）经接线后 H 级 0 条", () => {
    const raw = JSON.parse(readFileSync(path.join(ROOT, "fixtures", "builds", "zol-9916340.json"), "utf8")) as {
      items: Array<{ category: string; rawText: string }>;
    };
    const { build: normalized } = validateBuildInput(
      {
        id: "zol-t44",
        items: raw.items.map((it) => ({ category: it.category, quantity: 1, partId: null, rawText: it.rawText })),
      },
      catalog,
      TS,
    );
    const { build: reconciled } = reconcileBuildTitles(normalized, catalog);
    const report = auditBuild(reconciled, makeCtx());

    // 验收 11（v1.0 标准 3）：真实合理配置 H 级违规 0 条
    expect(report.violationGroups.hard).toHaveLength(0);
    // T-2.5 接线后的能力：精确锁定当前 6 项可解析、mustClarify 4 项
    expect(reconciled.items.filter((i) => i.partId !== null)).toHaveLength(6);
    expect(report.mustClarify).toHaveLength(4);
  });
});

describe("T-4.4 真实库 · 旧 fixture 的失效已如实记录", () => {
  it("synthetic-broken-01 的 partId 在真实库中几乎全部不存在（说明为何另造 02-real）", () => {
    const raw = JSON.parse(
      readFileSync(path.join(ROOT, "fixtures", "builds", "synthetic-broken-01.json"), "utf8"),
    ) as { items: Array<{ partId: string | null }> };
    const withId = raw.items.filter((it) => it.partId !== null);
    const missing = withId.filter((it) => !catalog.byId.has(it.partId as string));
    // 实测 7/8 失效（仅致态 storage 的 ID 恰好与真实库一致）——这正是 C1 的成因：
    // 验收后型号库换成真实库，旧 partId 体系随之失效，而验收从未重跑。
    expect(missing.length).toBe(7);
    expect(withId.length).toBe(8);
  });
});

describe("真实库 · 主板型号后缀不得误配", () => {
  function reconcileOne(rawText: string) {
    const { build } = validateBuildInput(
      {
        id: "mb-suffix",
        items: [{ category: "motherboard", quantity: 1, partId: null, rawText }],
      },
      catalog,
      TS,
    );
    return reconcileBuildTitles(build, catalog).build.items[0];
  }

  it("TUF B850M-PLUS WIFI7 不得匹配到 ROG B850-A（TUF/ROG 与 MATX/ATX 都不同）", () => {
    const item = reconcileOne("华硕AMD主板/TUF GAMING B850M-PLUS WIFI7");
    expect(item?.partId).toBeNull();
    expect(item?.matchConfidence).toBe("none");
  });

  it("B760M-F D4 不得匹配到 B760M-A / B760-G（后缀不同即不同 SKU）", () => {
    const item = reconcileOne("华硕 B760M-F D4");
    expect(item?.partId).toBeNull();
    expect(item?.matchConfidence).toBe("none");
  });
});
