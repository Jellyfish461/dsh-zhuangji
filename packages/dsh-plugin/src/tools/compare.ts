import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  compareStatelessBuilds,
  derivedRules,
  type CompareToolOutput,
} from "core";

import { getManualRules } from "../manual-rules-loader.ts";
import { getPlatformTableForContext } from "../platform-table-loader.ts";
import { renderToolOutput } from "./render.ts";

export function createCompareTool() {
  return defineTool({
    name: "zhuangji_compare",
    description:
      "v3.0 无状态配置比较。对 A/B 两份轻量 Build 分别审计并比较包含范围、逐件差异、" +
      "条件化推荐与升级连带项。A/B 的观察严格隔离；未知规格保持 unknown，不能写成平手。" +
      "不抓价格、不保存会话；价格与规格只来自调用方提供的 ObservedOffer 或声明，并标注未核实项。",
    parameters: {
      buildA: {
        type: "object",
        additionalProperties: true,
        description:
          "A 侧轻量 Build：{ id?: string|null, items: StatelessBuildItem[] }；" +
          "每项可含 offers: ObservedOffer[]，字段含 platform/store/url/model/sku/" +
          "priceCents/stock/specs/sourceQuote/observedAt。",
      },
      buildB: {
        type: "object",
        additionalProperties: true,
        description: "B 侧轻量 Build，结构与 buildA 相同；不得与 A 共用来源观察。",
      },
      requirement: {
        type: "object",
        additionalProperties: true,
        description: "可选 Requirement，用于用途权重、条件推荐和预算状态。",
      },
    },
    timeoutMs: 5_000,
    host: "independent",
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => renderToolOutput("配置比较", value),
    },
    execute: async (args): Promise<Record<string, JsonValue>> => {
      const platformTable = await getPlatformTableForContext();
      const manualRules = await getManualRules(platformTable);
      const output = compareStatelessBuilds(
        {
          buildA: args.buildA,
          buildB: args.buildB,
          ...(args.requirement === undefined
            ? {}
            : { requirement: args.requirement }),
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

export type { CompareToolOutput };
