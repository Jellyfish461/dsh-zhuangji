import { describe, expect, it } from "vitest";

import type { Build, BuildItem, Catalog } from "../src/model/index.ts";
import { validateDeclaredEvidence } from "../src/extract/declared-evidence.ts";
import { auditBuild } from "../src/report/audit.ts";
import { derivedRules } from "../src/rules/derived/index.ts";

const NOW = "2026-11-16T21:00:00+08:00";

const EMPTY_CATALOG: Catalog = {
  version: "test",
  updatedAt: NOW,
  parts: [],
  byId: new Map(),
  byVariantKey: new Map(),
};

function item(
  category: BuildItem["category"],
  rawText: string,
  declared: NonNullable<BuildItem["declared"]>,
): BuildItem {
  return {
    category,
    quantity: 1,
    partId: null,
    rawText,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
    declared,
  };
}

function build(items: BuildItem[]): Build {
  return {
    id: "declared-evidence",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userText", rawText: null, label: null },
    createdAt: NOW,
  };
}

describe("declared 原文归属", () => {
  it("原文写明 M-ATX → MATX 声明保留", () => {
    const result = validateDeclaredEvidence(
      build([item("case", "乔思伯 D31 M-ATX 机箱", { supportedFormFactors: ["MATX"] })]),
    );

    expect(result.issues).toEqual([]);
    expect(result.build.items[0]?.declared).toEqual({ supportedFormFactors: ["MATX"] });
  });

  it("原文只写 M-ATX → ATX 声明必须剔除，不能被当成同一板型", () => {
    const result = validateDeclaredEvidence(
      build([item("case", "乔思伯 D31 M-ATX 机箱", { supportedFormFactors: ["ATX"] })]),
    );

    expect(result.build.items[0]?.declared).toBeUndefined();
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.field).toBe("supportedFormFactors");
    expect(result.issues[0]?.reason).toContain("未出现在本条原文中");
  });

  it("型号名不含 AM5 时，模型补的 socket=AM5 被剔除", () => {
    const result = validateDeclaredEvidence(
      build([item("cpu", "AMD Ryzen 5 9600X", { socket: "AM5", tdpW: 65 })]),
    );

    expect(result.build.items[0]?.declared).toBeUndefined();
    expect(result.issues.map((issue) => issue.field)).toEqual(["socket", "tdpW"]);
  });

  it("原文写明 650W 的电源声明保留", () => {
    const result = validateDeclaredEvidence(
      build([item("psu", "振华 650W 金牌", { wattageW: 650 })]),
    );

    expect(result.issues).toEqual([]);
    expect(result.build.items[0]?.declared).toEqual({ wattageW: 650 });
  });

  it("通用“支持”不能证明 hasIgpu=true", () => {
    const result = validateDeclaredEvidence(
      build([
        item("cpu", "AMD Ryzen 5 9600X 支持 WIFI 主板", {
          hasIgpu: true,
        }),
      ]),
    );

    expect(result.build.items[0]?.declared).toBeUndefined();
    expect(result.issues[0]?.field).toBe("hasIgpu");
  });

  it("原文 B650M 可证明 chipset=B650，且 M-ATX / DDR5 同时保留", () => {
    const result = validateDeclaredEvidence(
      build([
        item("motherboard", "华硕 B650M GAMING WIFI M-ATX DDR5", {
          chipset: "b650",
          formFactor: "MATX",
          memoryType: "DDR5",
        }),
      ]),
    );

    expect(result.issues).toEqual([]);
    expect(result.build.items[0]?.declared).toEqual({
      chipset: "B650",
      formFactor: "MATX",
      memoryType: "DDR5",
    });
  });

  it("原文 1TB / PCI-E 4.0 可证明容量、NVMe 与 PCIe 版本声明", () => {
    const result = validateDeclaredEvidence(
      build([
        item("storage", "金士顿 NV3 1TB PCI-E 4.0", {
          capacityGb: 1000,
          interface: "PCIe",
          pcieVersion: 4,
        }),
      ]),
    );

    expect(result.issues).toEqual([]);
    expect(result.build.items[0]?.declared).toEqual({
      capacityGb: 1000,
      interface: "NVMe",
      pcieVersion: 4,
    });
  });

  it("原文“金牌”可证明 efficiency=80Plus Gold", () => {
    const result = validateDeclaredEvidence(
      build([item("psu", "振华 650W 金牌", { efficiency: "80Plus Gold" })]),
    );

    expect(result.issues).toEqual([]);
    expect(result.build.items[0]?.declared).toEqual({ efficiency: "80Plus Gold" });
  });

  it("原文“双插槽”可证明 memorySlots=2", () => {
    const result = validateDeclaredEvidence(
      build([item("motherboard", "华硕 B650M 双插槽 DDR5", { memorySlots: 2 })]),
    );

    expect(result.issues).toEqual([]);
    expect(result.build.items[0]?.declared).toEqual({ memorySlots: 2 });
  });
});

describe("报告分组按最终 severity", () => {
  it("声明值触发的 H 规则降级后进入风险组，不进入 hard 组", () => {
    const report = auditBuild(
      build([
        item("cpu", "AMD Ryzen 5 9600X", { socket: "AM5" }),
        item("motherboard", "华硕 B760M-F D4", {
          socket: "LGA1700",
          memoryType: "DDR4",
        }),
      ]),
      {
        requirement: null,
        platformTable: { version: "none", platforms: {} },
        now: NOW,
        catalog: EMPTY_CATALOG,
        rules: derivedRules,
        evidence: [],
        pricing: [],
      },
    );

    const socketRule = report.projection.data.violations.find(
      (violation) => violation.ruleId === "cpu.mb.socket-match",
    );
    expect(socketRule?.severity).toBe("warning");
    expect(report.violationGroups.hard).toEqual([]);
    expect(report.violationGroups.risk.map((violation) => violation.ruleId)).toContain(
      "cpu.mb.socket-match",
    );
    expect(report.projection.conclusion.verdict).not.toContain("发现 1 处硬伤");
  });
});
