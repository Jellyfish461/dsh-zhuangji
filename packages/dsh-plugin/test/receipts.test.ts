import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { Build } from "core";
import { issueSpecReceipt, resolveCandidateSpecs, resolveSpecReceipts } from "../src/receipts.ts";

const NOW = "2026-11-16T21:00:00+08:00";
const TEMP_DIRS: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "zhuangji-spec-receipt-"));
  TEMP_DIRS.push(root);
  return root;
}

afterEach(async () => {
  for (const root of TEMP_DIRS.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function build(rawText: string): Build {
  return {
    id: "spec-receipt-test",
    items: [
      {
        category: "gpu",
        quantity: 1,
        partId: null,
        rawText,
        matchConfidence: "none",
        matchCandidates: [],
        priceCents: null,
        priceRefs: [],
      },
    ],
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userText", rawText: null, label: null },
    createdAt: NOW,
  };
}

async function issue(root: string) {
  return issueSpecReceipt(
    root,
    {
      sourceUrl: "https://www.asus.com/motherboards-components/graphics-cards/tuf-gaming/",
      evidence: {
        sourceTitle: "ASUS TUF RTX 5070 显卡",
        sourceId: "www.asus.com",
        authority: "S1-official",
        observations: [
          {
            field: "lengthMm",
            value: 340,
            sourceQuote: "显卡长度：340mm",
          },
        ],
      },
      contentHash: "abc",
      member: {
        category: "gpu",
        brand: "华硕",
        targetRawText: "华硕 TUF RTX 5070 显卡",
        model: "ASUS TUF RTX 5070",
        pageModel: "TUF RTX 5070",
      },
    },
    NOW,
  );
}

describe("规格回执绑定", () => {
  it("targetRawText 完全一致时唯一绑定到配置项", async () => {
    const root = await tempRoot();
    const receipt = await issue(root);

    const resolved = await resolveSpecReceipts(
      root,
      build("华硕 TUF RTX 5070 显卡"),
      [receipt.receiptId],
      NOW,
    );

    expect(resolved.issues).toEqual([]);
    expect(resolved.observations).toEqual([
      expect.objectContaining({
        itemIndex: 0,
        field: "lengthMm",
        value: 340,
        authority: "S1-official",
        sourceId: "www.asus.com",
      }),
    ]);
  });

  it("同系列但型号/原文不同 → 拒绝挂接", async () => {
    const root = await tempRoot();
    const receipt = await issue(root);

    const byRawText = await resolveSpecReceipts(
      root,
      build("华硕 TUF RTX 5070 Ti 显卡"),
      [receipt.receiptId],
      NOW,
    );
    const byCandidate = await resolveCandidateSpecs(
      root,
      [receipt.receiptId],
      {
        category: "gpu",
        brand: "华硕",
        model: "ASUS TUF RTX 5070 Ti",
        rawText: "华硕 TUF RTX 5070 Ti 显卡",
      },
      NOW,
    );

    expect(byRawText.observations).toEqual([]);
    expect(byRawText.issues[0]?.reason).toContain("未命中");
    expect(byCandidate.declared).toEqual({});
    expect(byCandidate.issues[0]).toContain("不一致");
  });

  it("回执过期 → 不进入判定链", async () => {
    const root = await tempRoot();
    const receipt = await issue(root);

    const resolved = await resolveSpecReceipts(
      root,
      build("华硕 TUF RTX 5070 显卡"),
      [receipt.receiptId],
      "2026-11-16T22:00:01+08:00",
    );

    expect(resolved.observations).toEqual([]);
    expect(resolved.issues[0]?.reason).toContain("已过期");
  });

  it("F1 候选只接收回执中的 declared 值", async () => {
    const root = await tempRoot();
    const receipt = await issue(root);

    const resolved = await resolveCandidateSpecs(
      root,
      [receipt.receiptId],
      {
        category: "gpu",
        brand: "华硕",
        model: "ASUS TUF RTX 5070",
        rawText: "华硕 TUF RTX 5070 显卡",
      },
      NOW,
    );

    expect(resolved.issues).toEqual([]);
    expect(resolved.declared).toEqual({ lengthMm: 340 });
    expect(resolved.receiptIds).toEqual([receipt.receiptId]);
  });
});
