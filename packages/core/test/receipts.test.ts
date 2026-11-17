/** 契约 v1.13 / D6：生成回执内容绑定与校验。 */

import { describe, expect, it } from "vitest";

import type { Build } from "../src/model/index.ts";
import { buildContentHash, checkGenerationReceipt } from "../src/generate/receipts.ts";
import { validateBuildInput } from "../src/extract/validate-build.ts";

const NOW = "2026-11-16T12:00:00+08:00";

function build(overrides: Partial<Build> = {}): Build {
  return {
    id: "generated-1",
    items: [
      {
        category: "gpu",
        quantity: 1,
        partId: null,
        rawText: "RTX 5070 Ti",
        matchConfidence: "none",
        matchCandidates: [],
        priceCents: 699900,
        priceRefs: [],
        declared: { chipset: "RTX 5070 Ti" },
      },
    ],
    knownTotalCents: 699900,
    totalIsComplete: true,
    budgetStatus: "unknown",
    origin: { kind: "generated", rawText: null, label: null },
    createdAt: NOW,
    ...overrides,
  };
}

describe("generationReceipt 校验（契约 v1.13 / D6）", () => {
  it("没有回执 → 拒绝", () => {
    const result = checkGenerationReceipt(build(), NOW);

    expect(result.ok).toBe(false);
    expect(result.reason).toContain("缺少 generationReceipt");
  });

  it("回执与内容一致且在有效期内 → 通过", () => {
    const target = build();
    target.generationReceipt = {
      receiptId: "r1",
      issuedAt: NOW,
      expiresAt: "2026-11-17T12:00:00+08:00",
      buildHash: buildContentHash(target),
      tool: "zhuangji_build",
    };

    expect(checkGenerationReceipt(target, NOW)).toEqual({ ok: true, reason: null });
  });

  it("内容被改动（价格）→ 哈希不匹配，拒绝", () => {
    const target = build();
    const hash = buildContentHash(target);
    target.items[0].priceCents = 1;
    target.generationReceipt = {
      receiptId: "r1",
      issuedAt: NOW,
      expiresAt: "2026-11-17T12:00:00+08:00",
      buildHash: hash,
      tool: "zhuangji_build",
    };

    const result = checkGenerationReceipt(target, NOW);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("不匹配");
  });

  it("回执过期 → 拒绝", () => {
    const target = build();
    target.generationReceipt = {
      receiptId: "r1",
      issuedAt: "2026-11-14T12:00:00+08:00",
      expiresAt: "2026-11-15T12:00:00+08:00",
      buildHash: buildContentHash(target),
      tool: "zhuangji_build",
    };

    const result = checkGenerationReceipt(target, NOW);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("已过期");
  });

  it("字段插入顺序不影响内容哈希", () => {
    const a = build();
    const reordered: Build = {
      createdAt: a.createdAt,
      origin: a.origin,
      budgetStatus: a.budgetStatus,
      totalIsComplete: a.totalIsComplete,
      knownTotalCents: a.knownTotalCents,
      items: a.items,
      id: a.id,
    };

    expect(buildContentHash(reordered)).toBe(buildContentHash(a));
  });

  it("生成 Build 经 validateBuildInput 规范化后哈希不变（可复检）", () => {
    const target = build();
    const catalog = {
      version: "test",
      updatedAt: NOW,
      parts: [],
      byId: new Map(),
      byVariantKey: new Map(),
    };
    const { build: normalized } = validateBuildInput(target, catalog, NOW);

    expect(buildContentHash(normalized)).toBe(buildContentHash(target));
  });
});
