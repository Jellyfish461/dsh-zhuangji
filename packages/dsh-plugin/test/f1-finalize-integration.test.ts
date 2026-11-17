import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  Build,
  CoreCategory,
  MarketPlatform,
  PricePageEvidence,
  SpecPageEvidence,
} from "core";

import { issuePriceReceipt, issueSpecReceipt } from "../src/receipts.ts";
import { createAuditTool } from "../src/tools/audit.ts";
import { createBuildTool } from "../src/tools/build.ts";
import { createFinalizeTool } from "../src/tools/finalize.ts";

const TEMP_DIRS: string[] = [];
const NOW = new Date().toISOString();
const PUBLISHED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const REQUIREMENT = {
  budgetCents: 900000,
  usageWeights: { gaming: 1 },
  targetResolution: "1440p",
  targetRefreshHz: 165,
};

interface Candidate {
  category: CoreCategory;
  brand: string;
  model: string;
  rawText: string;
  priceCents: number;
  declared: Record<string, string | number | boolean | string[] | number[]>;
}

const CANDIDATES: Candidate[] = [
  {
    category: "cpu",
    brand: "AMD",
    model: "锐龙 7 9700X",
    rawText: "AMD 锐龙 7 9700X",
    priceCents: 150000,
    declared: {
      socket: "AM5",
      cores: 8,
      threads: 16,
      tdpW: 120,
      pl2W: 162,
      hasIgpu: true,
      memoryTypes: ["DDR5"],
      generation: "Zen5",
    },
  },
  {
    category: "gpu",
    brand: "NVIDIA",
    model: "GeForce RTX 5070",
    rawText: "NVIDIA GeForce RTX 5070",
    priceCents: 320000,
    declared: {
      chipset: "RTX 5070",
      vramGb: 12,
      lengthMm: 300,
      thicknessSlots: 2,
      powerConnectors: ["8pin", "8pin"],
      tdpW: 250,
    },
  },
  {
    category: "motherboard",
    brand: "华硕",
    model: "B650M 重炮手",
    rawText: "华硕 B650M 重炮手",
    priceCents: 70000,
    declared: {
      socket: "AM5",
      chipset: "B650",
      formFactor: "MATX",
      memoryType: "DDR5",
      memorySlots: 4,
      m2Slots: 2,
      hasFrontUsbC: true,
    },
  },
  {
    category: "memory",
    brand: "金士顿",
    model: "FURY 野兽 DDR5 6000 32GB",
    rawText: "金士顿 FURY 野兽 DDR5 6000 32GB",
    priceCents: 60000,
    declared: {
      memoryType: "DDR5",
      totalCapacityGb: 32,
      kitCount: 2,
      perStickGb: 16,
      speedMts: 6000,
    },
  },
  {
    category: "storage",
    brand: "金士顿",
    model: "NV3 1TB",
    rawText: "金士顿 NV3 1TB",
    priceCents: 50000,
    declared: {
      interface: "NVMe",
      capacityGb: 1000,
      pcieVersion: 4,
    },
  },
  {
    category: "psu",
    brand: "海韵",
    model: "FOCUS GX-750",
    rawText: "海韵 FOCUS GX-750",
    priceCents: 60000,
    declared: {
      wattageW: 750,
      efficiency: "80Plus Gold",
      modular: "full",
      lengthMm: 150,
      connectors: ["8pin", "8pin", "8pin"],
    },
  },
  {
    category: "cooler",
    brand: "利民",
    model: "PA120",
    rawText: "利民 PA120",
    priceCents: 35000,
    declared: {
      type: "air",
      tdpRatingW: 220,
      heightMm: 150,
      supportedSockets: ["AM5"],
    },
  },
  {
    category: "case",
    brand: "先马",
    model: "平头哥 M1",
    rawText: "先马 平头哥 M1",
    priceCents: 30000,
    declared: {
      supportedFormFactors: ["ATX", "MATX", "ITX"],
      maxGpuLengthMm: 350,
      maxCoolerHeightMm: 170,
      radiatorSupport: [240, 360],
    },
  },
];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "zhuangji-f1-finalize-"));
  TEMP_DIRS.push(root);
  return root;
}

afterEach(async () => {
  for (const root of TEMP_DIRS.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function execution(sessionId: string): never {
  return { agent: { id: sessionId }, callId: "call-f1-finalize" } as never;
}

function quoteFor(candidate: Candidate, field: string, value: Candidate["declared"][string]): string {
  if (field === "hasIgpu") return `${candidate.rawText} 核显：支持`;
  if (field === "hasFrontUsbC") return `${candidate.rawText} 前置 USB-C：支持`;
  if (field === "hasDram") return `${candidate.rawText} DRAM 独立缓存：支持`;
  if (field === "powerConnectors" || field === "connectors") {
    const entries = value as string[];
    return `${candidate.rawText} ${field}：${entries[0]} x ${entries.length}`;
  }
  return `${candidate.rawText} ${field}：${(value as Array<string | number>).join?.(" / ") ?? String(value)}`;
}

async function priceReceipt(root: string, candidate: Candidate): Promise<string> {
  const platform: MarketPlatform = "jd";
  const evidence: PricePageEvidence = {
    sourceTitle: `${candidate.rawText} - 京东`,
    sourceQuote: `${candidate.rawText} 当前价 ¥${candidate.priceCents / 100}，现货`,
    publishedAt: PUBLISHED,
    priceMinCents: candidate.priceCents,
    priceMaxCents: candidate.priceCents,
    platform,
  };
  const receipt = await issuePriceReceipt(
    root,
    {
      kind: "product",
      sourceUrl: "https://item.jd.com/100012043978.html",
      evidence,
      contentHash: `hash-${candidate.category}`,
      members: [
        {
          category: candidate.category,
          brand: candidate.brand,
          model: candidate.model,
        },
      ],
      bundleId: null,
      priceCents: candidate.priceCents,
      estimatedMinCents: null,
      estimatedMaxCents: null,
    },
    NOW,
  );
  return receipt.receiptId;
}

async function specReceipt(root: string, candidate: Candidate): Promise<string> {
  const observations = Object.entries(candidate.declared).map(([field, value]) => ({
    field,
    value,
    sourceQuote: quoteFor(candidate, field, value),
  }));
  const evidence: SpecPageEvidence = {
    sourceTitle: `${candidate.rawText} 官方规格`,
    sourceId: "official",
    authority: "S1-official",
    observations,
  };
  const receipt = await issueSpecReceipt(
    root,
    {
      sourceUrl: "https://www.amd.com/zh-cn/products/processors/desktops/ryzen/9000-series.html",
      evidence,
      contentHash: `spec-${candidate.category}`,
      member: {
        category: candidate.category,
        brand: candidate.brand,
        targetRawText: candidate.rawText,
        model: candidate.model,
      },
    },
    NOW,
  );
  return receipt.receiptId;
}

describe("F1 生成 → 体检 → finalize 端到端", () => {
  it("生成 Build 带 priceRefs，buildId 可完成复检并签发 finalId", async () => {
    const root = await tempRoot();
    const buildTool = createBuildTool(root);
    const auditTool = createAuditTool(root);
    const finalizeTool = createFinalizeTool(root);
    const cpuGpuCandidates = [];
    const componentCandidates = [];
    const specReceiptIds: string[] = [];
    for (const candidate of CANDIDATES) {
      const [priceId, specId] = await Promise.all([
        priceReceipt(root, candidate),
        specReceipt(root, candidate),
      ]);
      specReceiptIds.push(specId);
      const input = {
        category: candidate.category,
        brand: candidate.brand,
        model: candidate.model,
        rawText: candidate.rawText,
        priceCents: candidate.priceCents,
        specReceiptIds: [specId],
        offer: { receiptId: priceId },
      };
      if (candidate.category === "cpu" || candidate.category === "gpu") {
        cpuGpuCandidates.push(input);
      } else {
        componentCandidates.push(input);
      }
    }

    const built = (await buildTool.execute(
      {
        requirement: REQUIREMENT,
        cpuGpuCandidates,
        componentCandidates,
      },
      execution("session-e2e"),
    )) as {
      result?: { status: string; options: Array<{ build: Build }> };
      f1Workflow?: { workflowId: string };
    };

    expect(built.result?.status).toBe("feasible");
    expect(built.f1Workflow?.workflowId).toMatch(/^[0-9a-f-]{36}$/);
    const build = built.result?.options[0]?.build;
    expect(build).toBeDefined();
    if (!build || !built.f1Workflow) return;
    expect(build.items).toHaveLength(8);
    expect(build.items.every((item) => item.priceRefs.length > 0)).toBe(true);
    expect(build.origin.kind).toBe("generated");

    const audited = (await auditTool.execute(
      {
        buildId: build.id,
        f1WorkflowId: built.f1Workflow.workflowId,
        specObservationReceiptIds: specReceiptIds,
      },
      execution("session-e2e"),
    )) as {
      readyForFinalize?: boolean;
      auditReceipt?: { receiptId: string };
      researchTargets?: unknown[];
      violationGroups?: { hard: unknown[] };
      inputError?: string;
    };

    expect(audited.inputError).toBeUndefined();
    expect(audited.violationGroups?.hard).toHaveLength(0);
    expect(audited.researchTargets).toHaveLength(0);
    expect(audited.readyForFinalize).toBe(true);
    expect(audited.auditReceipt?.receiptId).toBeTruthy();

    const finalized = (await finalizeTool.execute(
      {
        buildId: build.id,
        auditReceiptId: audited.auditReceipt?.receiptId,
        f1WorkflowId: built.f1Workflow.workflowId,
      },
      execution("session-e2e"),
    )) as { ok: boolean; finalReceipt?: { finalId?: string }; blockers?: string[] };

    expect(finalized.ok).toBe(true);
    expect(finalized.finalReceipt?.finalId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
