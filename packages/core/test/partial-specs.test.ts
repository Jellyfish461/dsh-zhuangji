/**
 * 未命中 SKU 时的「部分规格」体检（v0.9.1）。
 *
 * 真实场景：整机商配置单里的型号（i5-14490F、B760M-F D4、电竞叛客 5060 Ti X2W…）
 * 大多不在 OpenDB 快照里。此时不能直接退化成「查不了」——原文已经写明的
 * 插槽、内存代数、容量组成、功率、散热类型必须继续参与判定。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Build, BuildItem, Catalog } from "../src/model/index.ts";
import { loadCatalog } from "../src/catalog/index.ts";
import { validateBuildInput } from "../src/extract/validate-build.ts";
import { reconcileBuildTitles } from "../src/extract/reconcile.ts";
import { auditBuild } from "../src/report/audit.ts";
import { derivedRules } from "../src/rules/derived/index.ts";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const TS = "2026-10-19T21:00:00+08:00";

let catalog: Catalog;

beforeAll(async () => {
  catalog = await loadCatalog(path.join(ROOT, "test", "fixtures", "catalog-profile-test"));
});

function item(category: BuildItem["category"], rawText: string): BuildItem {
  return {
    category,
    quantity: 1,
    partId: null,
    rawText,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
  };
}

function makeBuild(items: BuildItem[]): Build {
  return {
    id: "partial-specs",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userText", rawText: null, label: null },
    createdAt: TS,
  };
}

function run(items: BuildItem[]) {
  const { build: normalized } = validateBuildInput(makeBuild(items), catalog, TS);
  const { build } = reconcileBuildTitles(normalized, catalog);
  const report = auditBuild(build, {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: TS,
    catalog,
    rules: derivedRules,
    evidence: [],
    pricing: [],
  });
  return { build, report };
}

const USER_ITEMS: BuildItem[] = [
  item("cpu", "i5-14490F 盒"),
  item("cooler", "酷里奥 A41 H ARGB 4热管单塔"),
  item("motherboard", "华硕 B760M-F D4"),
  item("gpu", "电竞叛客 RTX 5060 Ti X2W 8G"),
  item("storage", "惠普 EX900 PLUS 1TB"),
  item("memory", "储奇 玄奘 3200 C16 8G×2"),
  item("case", "鑫谷 U502 幻夜白（海景房 240）"),
  item("psu", "先马 DT650 白牌直出 650W"),
];

describe("未命中 SKU 时仍抽取原文已写明的参数", () => {
  it("CPU：从 i5-14490F 得到 LGA1700 与 DDR4/DDR5 支持", () => {
    const { build } = run([item("cpu", "i5-14490F 盒")]);
    expect(build.items[0].declared).toEqual({
      socket: "LGA1700",
      memoryTypes: ["DDR4", "DDR5"],
    });
  });

  it("主板：B760M-F D4 → LGA1700 / b760 / MATX / DDR4", () => {
    const { build } = run([item("motherboard", "华硕 B760M-F D4")]);
    expect(build.items[0].declared).toEqual({
      socket: "LGA1700",
      chipset: "b760",
      formFactor: "MATX",
      memoryType: "DDR4",
    });
  });

  it("内存：8G×2 3200 C16 → 16GB / 2 条 / CL16", () => {
    const { build } = run([item("memory", "储奇 玄奘 3200 C16 8G×2")]);
    expect(build.items[0].declared).toEqual({
      speedMts: 3200,
      kitCount: 2,
      perStickGb: 8,
      totalCapacityGb: 16,
      casLatency: 16,
    });
  });

  it("电源：DT650 白牌直出 650W → 650W / 80Plus White / 非模组", () => {
    const { build } = run([item("psu", "先马 DT650 白牌直出 650W")]);
    expect(build.items[0].declared).toEqual({
      wattageW: 650,
      efficiency: "80Plus White",
      modular: "none",
    });
  });

  it("散热：4热管单塔 → air；显卡/硬盘继续抽芯片、显存、容量", () => {
    const { build } = run(USER_ITEMS);
    expect(build.items[1].declared).toEqual({ type: "air" });
    expect(build.items[3].declared).toEqual({ chipset: "rtx5060ti", vramGb: 8 });
    expect(build.items[4].declared).toEqual({ capacityGb: 1000 });
  });
});

describe("部分规格足以做交叉判定（不需要 SKU 命中）", () => {
  it("用户这套单子：插槽与内存代际一致 → 不出硬伤，也不再把 CPU/主板记成「缺少」", () => {
    const { report } = run(USER_ITEMS);
    const hard = report.projection.data.violations.filter((v) => v.severity === "error");
    expect(hard).toEqual([]);
    // 关键：不能把「全部未收录」渲染成「未发现硬伤」这种容易被读成「没问题」的结论
    expect(report.projection.conclusion.verdict).toContain("覆盖不足：8/8");
    expect(report.projection.conclusion.verdict).toContain("不能当作");
    const absent = report.projection.evidence.gaps.filter(
      (g) => g.kind === "partAbsent" && /cpu\.socket|mb\.socket/.test(g.description),
    );
    expect(absent).toEqual([]);
  });

  it("CPU 是 AM5、主板是 B760 D4 → 抓到插槽不匹配（声明值 → warning，不冒充确定结论）", () => {
    const { report } = run([
      item("cpu", "AMD Ryzen 7 9800X3D"),
      item("motherboard", "华硕 B760M-F D4"),
    ]);
    const v = report.projection.data.violations.find((x) => x.ruleId === "cpu.mb.socket-match");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("warning");
    expect(v?.basis).toBe("estimated");
  });

  it("主板是 DDR4、内存写 DDR5 → 抓到内存代际不匹配", () => {
    const { report } = run([
      item("motherboard", "华硕 B760M-F D4"),
      item("memory", "某品牌 DDR5 6000 C30 16G×2"),
    ]);
    const v = report.projection.data.violations.find((x) => x.ruleId === "mem.type-match-mb");
    expect(v).toBeDefined();
    expect(v?.severity).toBe("warning");
  });

  it("追问话术承认「你写了型号」，不再让你重复提供型号", () => {
    const { report } = run([item("cpu", "i5-14490F 盒")]);
    expect(report.mustClarify).toHaveLength(1);
    expect(report.mustClarify[0].askSeller).toContain("配置单写的是「i5-14490F 盒」");
    expect(report.mustClarify[0].askSeller).toContain("插槽");
    expect(report.mustClarify[0].askSeller).not.toContain("请提供 CPU 的具体型号");
  });
});
