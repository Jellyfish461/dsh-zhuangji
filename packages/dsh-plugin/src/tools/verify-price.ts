/**
 * zhuangji_verify_price（F1-17）。
 *
 * 通过 DSH `web_fetch` 重新抓取页面，提取标题、日期、完整型号与价格；只有
 * 证据能在同一段连续原文中定位时才签发 1 小时有效的价格回执。
 */

import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import type { Context } from "@deepseek-ai/cordis";
import {
  forbiddenPricePageReason,
  parsePricePage,
  type CoreCategory,
  type PricePageMember,
} from "core";

import { issuePriceReceipt, priceContentHash } from "../receipts.ts";
import { fetchReadablePage } from "../page-fetch.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderVerifyValue(value: unknown): string {
  const data = isRecord(value) ? value : null;
  if (!data) return "价格复验返回异常。";
  if (data.ok !== true) {
    return `价格复验未通过：${String(data.reason ?? "未知原因")}`;
  }
  const receipt = isRecord(data.receipt) ? data.receipt : null;
  return [
    "【结论】价格回执已签发，可交给 zhuangji_build 使用。",
    "",
    "【数据】",
    `  回执：${String(receipt?.receiptId ?? "")}`,
    `  页面：${String(receipt?.sourceTitle ?? "")}`,
    `  链接：${String(receipt?.sourceUrl ?? "")}`,
    `  页面日期：${String(receipt?.publishedAt ?? "")}`,
    `  逐字引用：${String(receipt?.sourceQuote ?? "")}`,
    `  有效期至：${String(receipt?.expiresAt ?? "")}`,
  ].join("\n");
}

export function createVerifyPriceTool(ctx: Context, dataRoot: string) {
  return defineTool({
    name: "zhuangji_verify_price",
    description:
      "重新抓取一个商品页/单型号内容页，校验完整型号、页面日期与独立价格后签发短期价格回执。" +
      "zhuangji_build 只接受本工具签发、未过期且一次性的 receiptId；抓取失败、429、无日期或多型号页面一律拒绝。",
    parameters: {
      url: {
        type: "string",
        required: true,
        description: "要抓取的具体商品详情页或单型号内容页 URL；不能是搜索页/配置器/横评/论坛。",
      },
      kind: {
        type: "string",
        required: true,
        description: "product=电商成交价；estimate=行情估算。",
      },
      members: {
        type: "array",
        required: true,
        items: { type: "object", additionalProperties: true },
        description:
          "页面上的完整型号成员：[{category,brand,model}]。套装可传多个成员；single 只传一个。",
      },
      bundleId: {
        type: "string",
        description: "套装价格单元 ID；members 多于一个时必须提供。",
      },
      priceCents: {
        type: "number",
        description: "kind=product 时必填：页面到手价（整数分）。",
      },
      estimatedMinCents: {
        type: "number",
        description: "kind=estimate 时必填：页面行情区间下界（整数分）。",
      },
      estimatedMaxCents: {
        type: "number",
        description: "kind=estimate 时必填：页面行情区间上界（整数分）。",
      },
    },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderVerifyValue(value) }],
    },
    execute: async (args, exec) => {
      const fail = (reason: string): Record<string, JsonValue> => ({
        ok: false,
        reason,
      });
      const input = args as Record<string, unknown>;
      if (typeof input.url !== "string" || input.url.trim() === "") {
        return fail("url 必须是非空字符串");
      }
      // 先做 URL 硬禁，绝不能先抓取再判断：否则本机/内网/搜索页会被真实请求。
      const urlReason = forbiddenPricePageReason(input.url.trim());
      if (urlReason !== null) return fail(urlReason);
      if (input.kind !== "product" && input.kind !== "estimate") {
        return fail("kind 只能是 product 或 estimate");
      }
      if (!Array.isArray(input.members) || input.members.length === 0) {
        return fail("members 至少需要一个成员");
      }
      const members: PricePageMember[] = [];
      for (const raw of input.members) {
        if (!isRecord(raw)) return fail("members 每项必须是对象");
        if (
          typeof raw.category !== "string" ||
          typeof raw.brand !== "string" ||
          typeof raw.model !== "string" ||
          raw.brand.trim() === "" ||
          raw.model.trim() === ""
        ) {
          return fail("members 每项必须包含 category/brand/完整 model");
        }
        members.push({
          category: raw.category as CoreCategory,
          brand: raw.brand.trim(),
          model: raw.model.trim(),
        });
      }
      const bundleId =
        typeof input.bundleId === "string" && input.bundleId.trim() !== ""
          ? input.bundleId.trim()
          : null;
      if (members.length > 1 && bundleId === null) {
        return fail("多成员价格单元必须提供 bundleId");
      }
      const fetched = await fetchReadablePage(ctx, exec, input.url.trim());
      if (!fetched.ok) return fail(fetched.reason);
      const now = new Date().toISOString();
      const parsed = parsePricePage({
        url: fetched.page.url,
        title: fetched.page.title,
        text: fetched.page.text,
        kind: input.kind,
        members,
        ...(typeof input.priceCents === "number" ? { priceCents: input.priceCents } : {}),
        ...(typeof input.estimatedMinCents === "number"
          ? { estimatedMinCents: input.estimatedMinCents }
          : {}),
        ...(typeof input.estimatedMaxCents === "number"
          ? { estimatedMaxCents: input.estimatedMaxCents }
          : {}),
        now,
      });
      if (!parsed.ok) return fail(parsed.reason);
      const receipt = await issuePriceReceipt(
        dataRoot,
        {
          kind: input.kind,
          sourceUrl: fetched.page.url,
          evidence: parsed.evidence,
          contentHash: priceContentHash(fetched.page.html ?? fetched.page.text),
          members,
          bundleId,
          priceCents: input.kind === "product" ? (input.priceCents as number) : null,
          estimatedMinCents:
            input.kind === "estimate" ? (input.estimatedMinCents as number) : null,
          estimatedMaxCents:
            input.kind === "estimate" ? (input.estimatedMaxCents as number) : null,
        },
        now,
      );
      return {
        ok: true,
        receipt: receipt as unknown as JsonValue,
      };
    },
  });
}
