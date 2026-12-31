import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  auditStatelessBuild,
  derivedRules,
  type AuditToolOutput,
} from "core";

import { getManualRules } from "../manual-rules-loader.ts";
import { getPlatformTableForContext } from "../platform-table-loader.ts";
import { renderToolOutput } from "./render.ts";

const BUILD_SHAPE =
  "轻量 Build：{ id?: string|null, items: StatelessBuildItem[] }。每项字段：" +
  "category, quantity, rawText, brand, model, specs, offers, priceCents, bundleId。" +
  "金额一律整数分；缺失使用 null。";

const OFFER_SHAPE =
  "ObservedOffer 字段：platform, store, url, model, sku, priceCents, stock, specs, " +
  "sourceQuote, observedAt。只有宿主工具或用户实际提供的信息才能填写。";

export function createAuditTool() {
  return defineTool({
    name: "zhuangji_audit",
    description:
      "v3.0 无状态配置体检。对调用方提供的 Build 做确定性兼容性、规则、预算和缺口检查；" +
      "不抓网页、不保存会话、不要求 fixed workflow。缺规格或来源时返回 CoverageGap / unverified，" +
      "不能视为通过。可附带 Requirement 计算预算状态。" +
      `${BUILD_SHAPE}${OFFER_SHAPE}`,
    parameters: {
      build: {
        type: "object",
        additionalProperties: true,
        description: `待体检的 Build。${BUILD_SHAPE}`,
      },
      requirement: {
        type: "object",
        additionalProperties: true,
        description:
          "可选 Requirement：budgetCents、budgetFlexibility、usageWeights、targetResolution、" +
          "targetRefreshHz、software、reuseCategories、upgradeIntent、timeWindow、constraints。",
      },
    },
    timeoutMs: 5_000,
    host: "independent",
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => renderToolOutput("配置体检", value),
    },
    execute: async (args): Promise<Record<string, JsonValue>> => {
      const platformTable = await getPlatformTableForContext();
      const manualRules = await getManualRules(platformTable);
      const output = auditStatelessBuild(
        {
          build: args.build,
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

export type { AuditToolOutput };
