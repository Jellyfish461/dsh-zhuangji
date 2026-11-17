import { describe, expect, it } from "vitest";

import { createResearchPlanTool } from "../src/tools/research-plan.ts";

describe("zhuangji_research_plan", () => {
  it("跨多套配置去重同型号，并给出搜索 query", async () => {
    const tool = createResearchPlanTool({ tools: { get: () => undefined } } as never);
    const result = (await tool.execute(
      {
        builds: [
          {
            label: "A",
            itemsText: "cpu | AMD Ryzen 5 9600X\npsu | 振华 650W 金牌\n",
          },
          {
            label: "B",
            itemsText: "cpu | AMD Ryzen 5 9600X\npsu | 振华 650W 金牌\n",
          },
        ],
      } as never,
      {} as never,
    )) as {
      buildCount: number;
      targets: Array<{
        category: string;
        targetRawText: string;
        missingFields: string[];
        query: string;
      }>;
    };

    expect(result.buildCount).toBe(2);
    expect(result.targets).toHaveLength(2);
    expect(result.targets.map((target) => target.category)).toEqual(["cpu", "psu"]);
    expect(result.targets[0]?.query).toContain("官方规格");
    expect(result.targets[0]?.missingFields).toContain("tdpW");
  });

  it("自动执行 web_search，并把官方来源带回模型", async () => {
    const calls: unknown[] = [];
    const fakeSearch = {
      execute: async (args: unknown) => {
        calls.push(args);
        return { ok: true };
      },
      output: {
        render: () => [
          {
            type: "text",
            text:
              "Sources:\n" +
              "- [AMD Ryzen 5 9600X](https://www.amd.com/x) — TDP 65W; Socket AM5\n" +
              "- [ZOL 参数](https://detail.zol.com.cn/x.html) — 聚合参数",
          },
        ],
      },
    };
    const tool = createResearchPlanTool({
      tools: { get: (name: string) => (name === "web_search" ? fakeSearch : undefined) },
    } as never);

    const result = (await tool.execute(
      {
        builds: [
          {
            label: "A",
            itemsText: "cpu | AMD Ryzen 5 9600X\n",
          },
        ],
      } as never,
      {} as never,
    )) as {
      search: {
        available: boolean;
        queries: string[];
        sources: Array<{ authority: string; url: string }>;
      };
    };

    expect(calls).toHaveLength(1);
    expect(result.search.available).toBe(true);
    expect(result.search.sources).toEqual([
      {
        title: "AMD Ryzen 5 9600X",
        url: "https://www.amd.com/x",
        snippet: "TDP 65W; Socket AM5",
        authority: "S1-official",
      },
      {
        title: "ZOL 参数",
        url: "https://detail.zol.com.cn/x.html",
        snippet: "聚合参数",
        authority: "S3-aggregator",
      },
    ]);
  });

  it("15 套配置默认只返回表面计划，并明确要求先选 1–3 套深查", async () => {
    const tool = createResearchPlanTool({ tools: { get: () => undefined } } as never);
    const builds = Array.from({ length: 15 }, (_, index) => ({
      label: `配置 ${index + 1}`,
      itemsText: `cpu | 测试处理器 Model-${index + 1}\n`,
    }));
    const result = (await tool.execute({ builds } as never, {} as never)) as {
      mode: string;
      needsBuildSelection: boolean;
      totalTargets: number;
      omittedTargets: number;
      targets: Array<{ missingFields: string[] }>;
    };

    expect(result.mode).toBe("surface");
    expect(result.needsBuildSelection).toBe(true);
    expect(result.totalTargets).toBe(15);
    expect(result.targets).toHaveLength(6);
    expect(result.omittedTargets).toBe(9);
    expect(result.targets[0]?.missingFields.length).toBeLessThanOrEqual(3);
  });

  it("focusBuildIndexes 只深查选定配置，最多 3 套", async () => {
    const tool = createResearchPlanTool({ tools: { get: () => undefined } } as never);
    const builds = [
      { label: "A", itemsText: "cpu | AMD Ryzen 5 9600X\n" },
      { label: "B", itemsText: "gpu | 瀚铠 RX9070XT 16G 超合金\n" },
      { label: "C", itemsText: "psu | 振华 650W 金牌\n" },
    ];
    const result = (await tool.execute(
      { builds, focusBuildIndexes: [2] } as never,
      {} as never,
    )) as {
      mode: string;
      coveredBuildCount: number;
      totalTargets: number;
      targets: Array<{ category: string; buildLabels: string[] }>;
    };

    expect(result.mode).toBe("deep");
    expect(result.coveredBuildCount).toBe(1);
    expect(result.totalTargets).toBe(1);
    expect(result.targets[0]?.category).toBe("gpu");
    expect(result.targets[0]?.buildLabels).toEqual(["B"]);
  });

  it("风险优先级：显卡长度/供电排在存储容量之前", async () => {
    const tool = createResearchPlanTool({ tools: { get: () => undefined } } as never);
    const result = (await tool.execute(
      {
        builds: [
          {
            label: "A",
            itemsText:
              "storage | 金士顿 NV3 1TB\n" +
              "gpu | 华硕 TUF RTX 5070 显卡\n",
          },
        ],
      } as never,
      {} as never,
    )) as {
      targets: Array<{ category: string; risk: string; priority: number }>;
    };

    expect(result.targets[0]?.category).toBe("gpu");
    expect(result.targets[0]?.risk).toBe("high");
    expect(result.targets[0]?.priority).toBeGreaterThan(
      result.targets[1]?.priority ?? 0,
    );
  });
});
