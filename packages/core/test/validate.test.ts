/**
 * T-1.4：数据层 [req] 强制（catalog/validate.ts）。
 *  - 缺 [req] 字段的条目 → 标记 incomplete，报告明确指出（绝不静默通过）
 *  - loadCatalog 的 excludeIncomplete 开关决定是否排除
 *  - 真实库（OpenDB 构建）的可校验性烟测
 */

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Part } from "../src/model/index.ts";
import { loadCatalog, validateCatalogParts, validatePart } from "../src/catalog/index.ts";

// —— 最小合法 Part 工厂（基于契约 §3.1/§3.2 的 [req] 注解）——
function makePart(overrides: Partial<Part> & { specs: Part["specs"] }): Part {
  return {
    id: "part-cpu-test-missing",
    category: "cpu",
    variantKey: "cpu:test:test",
    brand: "Test",
    brandKey: "test",
    model: "Test CPU",
    modelKey: "test-cpu",
    aliases: ["TEST"],
    lifecycle: "current",
    releaseYear: 2025,
    evidenceIds: [],
    sources: [
      { sourceId: "user-input", url: null, fetchedAt: "2026-10-13T00:00:00+08:00", grade: "E1" },
    ],
    updatedAt: "2026-10-13T00:00:00+08:00",
    ...overrides,
  } as Part;
}

function makeCpuSpecs(overrides: Record<string, unknown> = {}): Part["specs"] {
  return {
    kind: "cpu",
    socket: "AM5",
    cores: 8,
    threads: 16,
    baseClockGhz: 4.7,
    boostClockGhz: 5.2,
    tdpW: 120,
    pl2W: 162,
    hasIgpu: true,
    memoryTypes: ["DDR5"],
    maxMemoryMts: 5600,
    pcieVersion: 5,
    pcieLanes: 24,
    generation: "Zen5",
    ...overrides,
  } as Part["specs"];
}

describe("validatePart：单条 [req] 校验", () => {
  it("缺 socket 的 CPU → complete=false，missing 明确指出 specs.socket", () => {
    const bad = makePart({ specs: makeCpuSpecs({ socket: null }) });
    const v = validatePart(bad);
    expect(v.complete).toBe(false);
    expect(v.missing).toContain("specs.socket");
  });

  it("空数组的 [req]（memoryTypes: []）视为缺失；[opt] 的 null（pl2W）不算缺失", () => {
    const emptyArray = makePart({ specs: makeCpuSpecs({ memoryTypes: [] }) });
    expect(validatePart(emptyArray).missing).toContain("specs.memoryTypes");

    const optNull = makePart({ specs: makeCpuSpecs({ pl2W: null, maxMemoryMts: null }) });
    expect(validatePart(optNull).complete).toBe(true);
  });

  it("Part 自身字段缺失（无 variantKey）也要报", () => {
    const bad = makePart({ specs: makeCpuSpecs() });
    const noVk = { ...bad, variantKey: null } as unknown as Part;
    const v = validatePart(noVk);
    expect(v.complete).toBe(false);
    expect(v.missing).toContain("variantKey");
  });

  it("cooler 缺 tdpRatingW（OpenDB 条目的普遍状态）→ incomplete（契约 [req]）", () => {
    const cooler = makePart({
      category: "cooler",
      specs: {
        kind: "cooler",
        type: "air",
        tdpRatingW: null,
        heightMm: 165,
        radiatorSizeMm: null,
        supportedSockets: ["AM5"],
        noiseDb: null,
      } as unknown as Part["specs"],
    });
    const v = validatePart(cooler);
    expect(v.complete).toBe(false);
    expect(v.missing).toContain("specs.tdpRatingW");
  });
});

describe("validateCatalogParts：批量校验与排除开关", () => {
  const good = makePart({
    id: "part-cpu-good",
    variantKey: "cpu:test:good",
    specs: makeCpuSpecs(),
  });
  const bad = makePart({
    id: "part-cpu-test-missing",
    variantKey: "cpu:test:bad",
    specs: makeCpuSpecs({ socket: null }),
  });

  it("默认只标记不剔除；报告含 id 与缺失字段", () => {
    const { parts, report } = validateCatalogParts([good, bad]);
    expect(parts).toHaveLength(2);
    expect(report.total).toBe(2);
    expect(report.incompleteCount).toBe(1);
    expect(report.incomplete[0]).toMatchObject({ id: "part-cpu-test-missing" });
    expect(report.incomplete[0].missing).toContain("specs.socket");
  });

  it("excludeIncomplete: true → 剔除不完整条目", () => {
    const { parts, report } = validateCatalogParts([good, bad], { excludeIncomplete: true });
    expect(parts).toHaveLength(1);
    expect(parts[0].id).toBe("part-cpu-good");
    expect(report.incompleteCount).toBe(1); // 报告仍如实记录被剔除者
  });
});

describe("loadCatalog：排除开关", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "catalog-validate-"));
    await mkdir(path.join(dir, "catalog"), { recursive: true });
    const good = makePart({
      id: "part-cpu-good",
      variantKey: "cpu:test:good",
      specs: makeCpuSpecs(),
    });
    const bad = makePart({
      id: "part-cpu-test-missing",
      variantKey: "cpu:test:bad",
      specs: makeCpuSpecs({ socket: null }),
    });
    await writeFile(
      path.join(dir, "catalog", "test.json"),
      JSON.stringify({
        version: "test",
        updatedAt: "2026-10-13T00:00:00+08:00",
        parts: [good, bad],
      }),
    );
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("默认：不排除（含不完整条目），调用方可事后校验", async () => {
    const c = await loadCatalog(path.join(dir, "catalog"));
    expect(c.parts).toHaveLength(2);
    const { report } = validateCatalogParts(c.parts);
    expect(report.incompleteCount).toBe(1);
  });

  it("excludeIncomplete: true → 加载即排除", async () => {
    const c = await loadCatalog(path.join(dir, "catalog"), { excludeIncomplete: true });
    expect(c.parts).toHaveLength(1);
    expect(c.parts[0].id).toBe("part-cpu-good");
    expect(c.byId.has("part-cpu-test-missing")).toBe(false);
  });
});
