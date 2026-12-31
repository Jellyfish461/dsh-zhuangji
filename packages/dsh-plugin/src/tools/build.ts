import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  buildStatelessRoutes,
  derivedRules,
  type BuildToolOutput,
} from "core";

import { getManualRules } from "../manual-rules-loader.ts";
import { getPlatformTableForContext } from "../platform-table-loader.ts";
import { renderToolOutput } from "./render.ts";

export function createBuildTool() {
  return defineTool({
    name: "zhuangji_build",
    description:
      "v3.0 无状态按预算生成。接收 Requirement 与调用方整理好的核心配件候选数组，" +
      "由确定性代码校验兼容性、按可用观察的最低价选取、套装价格只计一次、预算收敛并返回 1–3 条可调整路线。" +
      "工具不自行抓取网页，不保存隐藏会话，不要求固定调用顺序。" +
      "candidates 的每项是轻量 BuildItem 形状：category, quantity, rawText, brand, model, specs, offers, priceCents, bundleId；" +
      "offers 使用 ObservedOffer（platform/store/url/model/sku/priceCents/stock/specs/sourceQuote/observedAt）。" +
      "缺少需求或候选时返回 needInput 与 questions。",
    parameters: {
      requirement: {
        type: "object",
        additionalProperties: true,
        description:
          "Requirement：budgetCents（整数分）、budgetFlexibility、usageWeights、targetResolution、" +
          "targetRefreshHz、software、reuseCategories、upgradeIntent、timeWindow、constraints。" +
          "缺失关键项时工具返回 needInput。",
      },
      candidates: {
        type: "array",
        description:
          "调用方提供的候选数组，每项对应一个轻量 BuildItem（八大件之一）。" +
          "可同时给多个 CPU/GPU/主板等替代候选；同一 bundleId 的成员必须一起提供且价格一致。",
      },
    },
    timeoutMs: 5_000,
    host: "independent",
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => renderToolOutput("按预算生成", value),
    },
    execute: async (args): Promise<Record<string, JsonValue>> => {
      const platformTable = await getPlatformTableForContext();
      const manualRules = await getManualRules(platformTable);
      const output = buildStatelessRoutes(
        {
          ...(args.requirement === undefined
            ? {}
            : { requirement: args.requirement }),
          ...(args.candidates === undefined
            ? {}
            : { candidates: args.candidates }),
        },
        {
          now: new Date().toISOString(),
          rules: [...derivedRules, ...manualRules],
          platformTable,
        },
      );
      return output as unknown as Record<string, JsonValue>;
    },
  });
}

export type { BuildToolOutput };
