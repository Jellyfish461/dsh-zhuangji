import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createAuditTool } from "../src/tools/audit.ts";
import { createBuildTool } from "../src/tools/build.ts";
import { readF1Workflow } from "../src/workflows.ts";

const TEMP_DIRS: string[] = [];
const REQUIREMENT = {
  budgetCents: 800000,
  usageWeights: { gaming: 1 },
  targetResolution: "1440p",
  targetRefreshHz: 165,
};

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "zhuangji-f1-workflow-"));
  TEMP_DIRS.push(root);
  return root;
}

afterEach(async () => {
  for (const root of TEMP_DIRS.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function execution(sessionId: string): never {
  return { agent: { id: sessionId }, callId: "call-test" } as never;
}

function compactBuild(): string {
  return [
    "cpu | Intel Core i5-12400F | socket=LGA1700",
    "motherboard | 华硕 B760M-K D4 | socket=LGA1700; memoryType=DDR4",
    "gpu | 华硕 TUF RTX 5070 显卡 | lengthMm=340",
    "memory | 金士顿 16GB DDR4 3200 | memoryType=DDR4; totalCapacityGb=16",
    "storage | 金士顿 NV3 1TB PCI-E 4.0 | capacityGb=1000; interface=PCIe",
    "psu | 先马 DT650 | wattageW=650",
    "cooler | 利民 AX120 R SE | heightMm=155",
    "case | 先马 平头哥 M1 | maxGpuLengthMm=330",
  ].join("\n");
}

describe("F1 工作流封口", () => {
  it("planOnly 签发可持久化的工作流", async () => {
    const root = await tempRoot();
    const build = createBuildTool(root);

    const value = (await build.execute(
      { requirement: REQUIREMENT, planOnly: true },
      execution("session-a"),
    )) as { f1Workflow?: { workflowId: string; status: string } };

    expect(value.f1Workflow?.status).toBe("planned");
    expect(value.f1Workflow?.workflowId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const stored = await readF1Workflow(root, "session-a");
    expect(stored?.workflowId).toBe(value.f1Workflow?.workflowId);
    expect(stored?.status).toBe("planned");
  });

  it("同一会话进入 F1 后，手工 itemsText 体检被拒绝", async () => {
    const root = await tempRoot();
    const build = createBuildTool(root);
    const audit = createAuditTool(root);
    await build.execute(
      { requirement: REQUIREMENT, planOnly: true },
      execution("session-a"),
    );

    const value = (await audit.execute(
      { itemsText: compactBuild() },
      execution("session-a"),
    )) as { rejected?: boolean; reason?: string };

    expect(value.rejected).toBe(true);
    expect(value.reason).toContain("F1 工作流");
    expect(value.reason).toContain("手工");
    const rendered = (
      audit as unknown as {
        output: { render: (args: unknown, value: unknown) => Array<{ text: string }> };
      }
    ).output.render({}, value)[0]?.text;
    expect(rendered).toContain("体检被拒绝");
    expect(rendered).toContain("F1 工作流");
  });

  it("其他会话仍可做独立 F3 体检", async () => {
    const root = await tempRoot();
    const build = createBuildTool(root);
    const audit = createAuditTool(root);
    await build.execute(
      { requirement: REQUIREMENT, planOnly: true },
      execution("session-a"),
    );

    const value = (await audit.execute(
      { itemsText: compactBuild() },
      execution("session-b"),
    )) as { rejected?: boolean };

    expect(value.rejected).not.toBe(true);
    const rendered = (
      audit as unknown as {
        output: { render: (args: unknown, value: unknown) => Array<{ text: string }> };
      }
    ).output.render({}, value)[0]?.text;
    expect(rendered).toContain("不可定稿");
    expect(rendered).toContain("体检回执");
  });

  it("伪造或过期的工作流 ID 不能绕过生成", async () => {
    const root = await tempRoot();
    const build = createBuildTool(root);

    const value = (await build.execute(
      {
        requirement: REQUIREMENT,
        f1WorkflowId: "00000000-0000-4000-8000-000000000000",
        cpuGpuCandidates: [],
        componentCandidates: [],
      },
      execution("session-a"),
    )) as { rejected?: boolean; reason?: string };

    expect(value.rejected).toBe(true);
    expect(value.reason).toContain("f1WorkflowId");
  });
});
