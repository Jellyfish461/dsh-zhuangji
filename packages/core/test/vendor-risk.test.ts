import { describe, expect, it } from "vitest";

import type {
  Build,
  BuildItem,
  Catalog,
  Part,
  PartSpecs,
  ReportContext,
} from "../src/model/index.ts";
import { resolveParts } from "../src/catalog/index.ts";
import { evaluateRules } from "../src/rules/engine.ts";
import { derivedRules } from "../src/rules/derived/index.ts";

const TS = "2026-10-21T12:00:00+08:00";

function makePart(id: string, specs: PartSpecs): Part {
  return {
    id,
    category: specs.kind === "extra" ? "other" : specs.kind,
    variantKey: `${id}-vk`,
    brand: "TestBrand",
    brandKey: "testbrand",
    model: id,
    modelKey: id,
    aliases: [id],
    specs,
    lifecycle: "current",
    releaseYear: 2026,
    evidenceIds: [],
    sources: [
      { sourceId: "test", url: null, fetchedAt: TS, grade: "E1", authority: "S1-official" },
    ],
    updatedAt: TS,
  };
}

function makeCatalog(parts: Part[]): Catalog {
  return {
    version: "test",
    updatedAt: TS,
    parts,
    byId: new Map(parts.map((part) => [part.id, part])),
    byVariantKey: new Map(parts.map((part) => [part.variantKey, part])),
  };
}

function item(
  category: BuildItem["category"],
  part: Part | null,
  rawText = part?.model ?? category,
): BuildItem {
  return {
    category,
    quantity: 1,
    partId: part?.id ?? null,
    rawText,
    matchConfidence: part ? "exact" : "none",
    matchCandidates: [],
    priceCents: null,
    priceRefs: [],
  };
}

function build(items: BuildItem[]): Build {
  return {
    id: "vendor-risk-test",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userManual", rawText: null, label: null },
    createdAt: TS,
  };
}

function run(buildValue: Build, catalog: Catalog) {
  const ctx: ReportContext = {
    requirement: null,
    platformTable: { version: "none", platforms: {} },
    now: TS,
    catalog,
    rules: derivedRules,
    evidence: [],
    pricing: [],
  };
  return evaluateRules(buildValue, resolveParts(buildValue, catalog, TS), derivedRules, ctx);
}

const ssdQlc = makePart("ssd-qlc", {
  kind: "storage",
  interface: "NVMe",
  capacityGb: 1000,
  nand: "QLC",
  hasDram: false,
  tbw: 220,
  formFactor: "M.2 2280",
  pcieVersion: 4,
});

const ssdTlc = makePart("ssd-tlc", {
  ...ssdQlc.specs,
  nand: "TLC",
  hasDram: true,
  tbw: 600,
} as PartSpecs);

const psuWhite = makePart("psu-white", {
  kind: "psu",
  wattageW: 650,
  efficiency: "80Plus",
  modular: "none",
  lengthMm: 140,
  connectors: ["8pin", "8pin"],
  atxVersion: null,
});

const psuGold = makePart("psu-gold", {
  ...psuWhite.specs,
  efficiency: "80Plus Gold",
} as PartSpecs);

const memDual = makePart("mem-dual-32", {
  kind: "memory",
  memoryType: "DDR5",
  totalCapacityGb: 32,
  kitCount: 2,
  perStickGb: 16,
  speedMts: 6000,
  casLatency: 30,
  rank: "single",
  voltage: 1.35,
  expoProfile: true,
  xmpProfile: false,
});

describe("F2-05 风险提示", () => {
  it("QLC 触发写入与 TBW 核对，不直接判为低质", () => {
    const catalog = makeCatalog([ssdQlc]);
    const violations = run(build([item("storage", ssdQlc)]), catalog);
    const hint = violations.find((violation) => violation.ruleId === "storage.qlc-write-check");

    expect(hint?.severity).toBe("warning");
    expect(hint?.message).not.toContain("垃圾");
    expect(hint?.advice).toContain("TBW");
  });

  it("TLC 不触发 QLC 提示", () => {
    const catalog = makeCatalog([ssdTlc]);
    const violations = run(build([item("storage", ssdTlc)]), catalog);

    expect(
      violations.find((violation) => violation.ruleId === "storage.qlc-write-check"),
    ).toBeUndefined();
  });

  it("80Plus 白牌触发型号与保护核对，金牌不触发", () => {
    const whiteCatalog = makeCatalog([psuWhite]);
    const goldCatalog = makeCatalog([psuGold]);
    const white = run(build([item("psu", psuWhite)]), whiteCatalog);
    const gold = run(build([item("psu", psuGold)]), goldCatalog);

    expect(white.find((violation) => violation.ruleId === "psu.white-tier-check")?.severity).toBe(
      "warning",
    );
    expect(gold.find((violation) => violation.ruleId === "psu.white-tier-check")).toBeUndefined();
  });

  it("明确无风扇触发风道核对", () => {
    const catalog = makeCatalog([]);
    const violations = run(build([item("cooler", null, "被动散热 无风扇散热器")]), catalog);
    const hint = violations.find((violation) => violation.ruleId === "cooling.passive-check");

    expect(hint?.severity).toBe("warning");
    expect(hint?.message).toContain("散热余量");
  });

  it("32GB 双通道不会误报这些套路提示", () => {
    const catalog = makeCatalog([memDual, psuGold, ssdTlc]);
    const violations = run(
      build([
        item("memory", memDual, "DDR5 32GB（2×16GB）"),
        item("psu", psuGold),
        item("storage", ssdTlc),
      ]),
      catalog,
    );
    const vendorIds = new Set([
      "storage.qlc-write-check",
      "psu.white-tier-check",
      "cooling.passive-check",
    ]);

    expect(violations.filter((violation) => vendorIds.has(violation.ruleId))).toEqual([]);
  });
});
