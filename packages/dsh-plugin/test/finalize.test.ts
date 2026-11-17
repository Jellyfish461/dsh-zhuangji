import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildContentHash, type Build, type BuildItem } from "core";

import {
  issueAuditReceipt,
  type AuditReceiptRecord,
} from "../src/finality.ts";
import { issueGenerationReceipt } from "../src/receipts.ts";
import { createFinalizeTool } from "../src/tools/finalize.ts";
import {
  beginF1Workflow,
  bindGeneratedBuilds,
  requirementFingerprint,
} from "../src/workflows.ts";

const NOW = new Date().toISOString();
const TEMP_DIRS: string[] = [];
const REQUIREMENT = {
  budgetCents: 800000,
  usageWeights: { gaming: 1 },
  targetResolution: "1440p",
};
const CATEGORIES: BuildItem["category"][] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "zhuangji-finalize-"));
  TEMP_DIRS.push(root);
  return root;
}

afterEach(async () => {
  for (const root of TEMP_DIRS.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function execution(sessionId: string): never {
  return { agent: { id: sessionId }, callId: "call-finalize" } as never;
}

function generatedBuild(withPrices: boolean): Build {
  const items: BuildItem[] = CATEGORIES.map((category, index) => ({
    category,
    quantity: 1,
    partId: null,
    rawText: `${category} 测试件 ${index + 1}`,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: withPrices ? 10000 + index : null,
    priceRefs: withPrices
      ? [
          {
            observationId: `obs-${index}`,
            sourceId: "user-input",
            grade: "E1",
            observedAt: NOW,
            sourceKind: "user",
          },
        ]
      : [],
  }));
  const total = withPrices ? items.reduce((sum, item) => sum + (item.priceCents ?? 0), 0) : 0;
  return {
    id: "final-test-build",
    items,
    knownTotalCents: total,
    totalIsComplete: withPrices,
    budgetStatus: "feasible",
    origin: { kind: "generated", rawText: null, label: null },
    createdAt: NOW,
  };
}

async function readyWorkflow(
  root: string,
  sessionId: string,
  build: Build,
): Promise<{ workflowId: string; audit: AuditReceiptRecord }> {
  const generation = await issueGenerationReceipt(root, build, NOW);
  build.generationReceipt = generation;
  const hash = buildContentHash(build);
  const workflow = await beginF1Workflow(
    root,
    sessionId,
    requirementFingerprint(REQUIREMENT),
    NOW,
  );
  await bindGeneratedBuilds(
    root,
    sessionId,
    workflow.workflowId,
    [{ id: build.id, contentHash: hash, snapshot: build }],
    NOW,
  );
  const audit = await issueAuditReceipt(
    root,
    {
      build,
      buildHash: hash,
      hardCount: 0,
      riskCount: 0,
      researchTargetCount: 0,
      specObservationCount: 8,
      readyForFinalize: true,
      verdict: "未发现硬伤",
    },
    NOW,
  );
  return { workflowId: workflow.workflowId, audit };
}

describe("F1 最终放行", () => {
  it("按 buildId 读取生成快照，体检与八件价格齐全时签发 finalId", async () => {
    const root = await tempRoot();
    const build = generatedBuild(true);
    const { workflowId, audit } = await readyWorkflow(root, "session-final", build);
    const tool = createFinalizeTool(root);

    const value = (await tool.execute(
      { buildId: build.id, auditReceiptId: audit.receiptId, f1WorkflowId: workflowId },
      execution("session-final"),
    )) as { ok: boolean; finalReceipt?: { finalId?: string } };

    expect(value.ok).toBe(true);
    expect(value.finalReceipt?.finalId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("完整 build 回传仍可用，但 buildId 与 build 不一致时拒绝", async () => {
    const root = await tempRoot();
    const build = generatedBuild(true);
    const { workflowId, audit } = await readyWorkflow(root, "session-final", build);
    const tool = createFinalizeTool(root);

    const ok = (await tool.execute(
      { build, auditReceiptId: audit.receiptId, f1WorkflowId: workflowId },
      execution("session-final"),
    )) as { ok: boolean };
    expect(ok.ok).toBe(true);

    const mismatch = (await tool.execute(
      { build, buildId: "another-build", auditReceiptId: audit.receiptId },
      execution("session-final"),
    )) as { ok: boolean; reason?: string };
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reason).toContain("buildId 与传入 Build 不一致");
  });

  it("工作流没有快照时 buildId 不能放行，要求重新生成或传完整 Build", async () => {
    const root = await tempRoot();
    const build = generatedBuild(true);
    const generation = await issueGenerationReceipt(root, build, NOW);
    build.generationReceipt = generation;
    const hash = buildContentHash(build);
    const workflow = await beginF1Workflow(
      root,
      "session-final",
      requirementFingerprint(REQUIREMENT),
      NOW,
    );
    await bindGeneratedBuilds(
      root,
      "session-final",
      workflow.workflowId,
      [{ id: build.id, contentHash: hash }],
      NOW,
    );
    const audit = await issueAuditReceipt(
      root,
      {
        build,
        buildHash: hash,
        hardCount: 0,
        riskCount: 0,
        researchTargetCount: 0,
        specObservationCount: 8,
        readyForFinalize: true,
        verdict: "未发现硬伤",
      },
      NOW,
    );
    const tool = createFinalizeTool(root);

    const value = (await tool.execute(
      { buildId: build.id, auditReceiptId: audit.receiptId },
      execution("session-final"),
    )) as { ok: boolean; reason?: string };

    expect(value.ok).toBe(false);
    expect(value.reason).toContain("没有该 Build 的生成快照");
  });

  it("没有体检回执时拒绝放行", async () => {
    const root = await tempRoot();
    const build = generatedBuild(true);
    await readyWorkflow(root, "session-final", build);
    const tool = createFinalizeTool(root);

    const value = (await tool.execute(
      {
        build,
        auditReceiptId: "00000000-0000-4000-8000-000000000000",
      },
      execution("session-final"),
    )) as { ok: boolean; blockers?: string[] };

    expect(value.ok).toBe(false);
    expect(value.blockers?.join(" ")).toContain("重新调用 zhuangji_audit");
  });

  it("手工拼装 Build 即使有工作流也不能放行", async () => {
    const root = await tempRoot();
    const build = generatedBuild(true);
    const { workflowId, audit } = await readyWorkflow(root, "session-final", build);
    const manual: Build = {
      ...build,
      origin: { kind: "userText", rawText: "手工配置", label: null },
    };
    const tool = createFinalizeTool(root);

    const value = (await tool.execute(
      { build: manual, auditReceiptId: audit.receiptId, f1WorkflowId: workflowId },
      execution("session-final"),
    )) as { ok: boolean; reason?: string };

    expect(value.ok).toBe(false);
    expect(value.reason).toContain("手工拼装");
  });

  it("八大件缺价时拒绝放行，不能只凭无硬伤定稿", async () => {
    const root = await tempRoot();
    const build = generatedBuild(false);
    const { audit } = await readyWorkflow(root, "session-final", build);
    const tool = createFinalizeTool(root);

    const value = (await tool.execute(
      { build, auditReceiptId: audit.receiptId },
      execution("session-final"),
    )) as { ok: boolean; blockers?: string[] };

    expect(value.ok).toBe(false);
    expect(value.blockers?.some((blocker) => blocker.includes("没有确认价格"))).toBe(true);
  });

  it("体检回执标记仍有补证任务时拒绝放行", async () => {
    const root = await tempRoot();
    const build = generatedBuild(true);
    const generation = await issueGenerationReceipt(root, build, NOW);
    build.generationReceipt = generation;
    const hash = buildContentHash(build);
    const workflow = await beginF1Workflow(
      root,
      "session-final",
      requirementFingerprint(REQUIREMENT),
      NOW,
    );
    await bindGeneratedBuilds(
      root,
      "session-final",
      workflow.workflowId,
      [{ id: build.id, contentHash: hash, snapshot: build }],
      NOW,
    );
    const audit = await issueAuditReceipt(
      root,
      {
        build,
        buildHash: hash,
        hardCount: 0,
        riskCount: 1,
        researchTargetCount: 2,
        specObservationCount: 3,
        readyForFinalize: false,
        verdict: "仍需补证",
      },
      NOW,
    );
    const tool = createFinalizeTool(root);

    const value = (await tool.execute(
      { build, auditReceiptId: audit.receiptId },
      execution("session-final"),
    )) as { ok: boolean; reason?: string };

    expect(value.ok).toBe(false);
    expect(value.reason).toContain("不可放行");
  });
});
