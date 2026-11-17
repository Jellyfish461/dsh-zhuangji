import { describe, expect, it } from "vitest";

import type { Build, BuildItem, SpecObservationInput } from "../src/model/index.ts";
import { buildResearchTargets } from "../src/extract/research-plan.ts";

const NOW = "2026-11-16T23:30:00+08:00";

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

function build(items: BuildItem[]): Build {
  return {
    id: "research-plan",
    items,
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userText", rawText: null, label: null },
    createdAt: NOW,
  };
}

function observation(
  itemIndex: number,
  field: string,
  value: string | number | boolean,
  authority: SpecObservationInput["authority"] = "S1-official",
): SpecObservationInput {
  return {
    itemIndex,
    field,
    value,
    authority,
    sourceId: "official",
    sourceUrl: "https://www.amd.com/spec",
    sourceQuote: `${field}: ${String(value)}`,
    fetchedAt: NOW,
  };
}

describe("buildResearchTargets", () => {
  it("没有官网回执时，为 CPU/GPU 生成硬字段核查任务", () => {
    const targets = buildResearchTargets(
      build([item("cpu", "AMD Ryzen 5 9600X"), item("gpu", "华硕 TUF RTX 5070 显卡")]),
    );

    expect(targets).toHaveLength(2);
    expect(targets[0]).toEqual(
      expect.objectContaining({
        category: "cpu",
        targetRawText: "AMD Ryzen 5 9600X",
        missingFields: ["socket", "tdpW", "pl2W", "memoryTypes", "hasIgpu"],
      }),
    );
    expect(targets[0]?.query).toContain("官方规格");
    expect(targets[1]?.missingFields).toEqual([
      "lengthMm",
      "thicknessSlots",
      "powerConnectors",
      "tdpW",
    ]);
  });

  it("S1/S2 回执覆盖的字段从任务中移除，S3 不算解决", () => {
    const source = build([item("cpu", "AMD Ryzen 5 9600X")]);
    const targets = buildResearchTargets(source, [
      observation(0, "socket", "AM5"),
      observation(0, "tdpW", 65, "S3-aggregator"),
    ]);

    expect(targets[0]?.missingFields).toEqual(["tdpW", "pl2W", "memoryTypes", "hasIgpu"]);
  });

  it("同一品类同一原文只生成一个核查任务", () => {
    const targets = buildResearchTargets(
      build([item("psu", "振华 650W 金牌"), item("psu", "振华 650W 金牌")]),
    );

    expect(targets).toHaveLength(1);
  });
});
