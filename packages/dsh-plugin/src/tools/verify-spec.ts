/**
 * zhuangji_verify_spec：抓取官方/可信规格页并签发规格回执。
 *
 * 模型可以提供“应该看哪一页、哪个字段、页面原句”，但权威等级、页面标题、
 * 实际正文和回执时间都由工具决定。`zhuangji_audit/compare` 只消费 receiptId。
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  forbiddenSpecPageReason,
  parseSpecPage,
  type CoreCategory,
  type SpecPageMember,
  type SpecPageObservationRequest,
} from "core";

import { fetchReadablePage } from "../page-fetch.ts";
import { issueSpecReceipt, priceContentHash } from "../receipts.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderVerifySpecValue(value: unknown): string {
  const data = isRecord(value) ? value : null;
  if (!data) return "规格复验返回异常。";
  if (data.ok !== true) {
    return `规格复验未通过：${String(data.reason ?? "未知原因")}`;
  }
  const receipt = isRecord(data.receipt) ? data.receipt : null;
  const observations = Array.isArray(receipt?.observations)
    ? receipt.observations
    : [];
  const lines = [
    "【结论】规格回执已签发，可交给 zhuangji_audit / zhuangji_compare 使用。",
    "",
    "【数据】",
    `  回执：${String(receipt?.receiptId ?? "")}`,
    `  页面：${String(receipt?.sourceTitle ?? "")}`,
    `  链接：${String(receipt?.sourceUrl ?? "")}`,
    `  权威：${String(receipt?.authority ?? "")}`,
    `  有效期至：${String(receipt?.expiresAt ?? "")}`,
  ];
  for (const observation of observations) {
    if (!isRecord(observation)) continue;
    lines.push(
      `  ${String(observation.field)}=${JSON.stringify(observation.value)} · ${String(
        observation.sourceQuote,
      )}`,
    );
  }
  return lines.join("\n");
}

export function createVerifySpecTool(ctx: Context, dataRoot: string) {
  return defineTool({
    name: "zhuangji_verify_spec",
    description:
      "通过 DSH web_fetch 抓取单型号官网/可信规格页，校验页面标题、实际正文和逐字引用后签发短期规格回执。" +
      "权威等级由 URL 域名决定；模型不能自报 S1/S2。audit/compare 只接受本工具签发的规格 receiptId。",
    parameters: {
      url: {
        type: "string",
        required: true,
        description: "具体单型号规格页 URL；不能是搜索页、论坛、配置器或内网地址。",
      },
      member: {
        type: "object",
        required: true,
        additionalProperties: true,
        description:
          "配置项身份：{category, brand, targetRawText, model, pageModel?}。" +
          "targetRawText 是该配置项原文；model 与 F1 候选 model 用同一字符串（品牌放 brand，" +
          "不要靠猜测改写）；pageModel 是页面标题中的型号，省略时等于 model。",
      },
      observations: {
        type: "array",
        required: true,
        items: { type: "object", additionalProperties: true },
        description:
          "待校验字段：[{field,value,sourceQuote}]。sourceQuote 必须是从页面实际抓取正文中可定位的连续原句；" +
          "工具会重新抓页，不接受模型改写或自报权威等级。",
      },
    },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderVerifySpecValue(value) }],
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
      const urlReason = forbiddenSpecPageReason(input.url.trim());
      if (urlReason !== null) return fail(urlReason);
      if (!isRecord(input.member)) return fail("member 必须是对象");
      if (
        typeof input.member.category !== "string" ||
        typeof input.member.brand !== "string" ||
        typeof input.member.targetRawText !== "string" ||
        typeof input.member.model !== "string" ||
        input.member.brand.trim() === "" ||
        input.member.targetRawText.trim() === "" ||
        input.member.model.trim() === ""
      ) {
        return fail("member 必须包含 category/brand/targetRawText/完整 model");
      }
      if (!Array.isArray(input.observations) || input.observations.length === 0) {
        return fail("observations 至少需要一条字段证据");
      }
      const observations: SpecPageObservationRequest[] = [];
      for (const raw of input.observations) {
        if (
          !isRecord(raw) ||
          typeof raw.field !== "string" ||
          typeof raw.sourceQuote !== "string"
        ) {
          return fail("observations 每项必须是 {field,value,sourceQuote}");
        }
        if (!("value" in raw)) return fail(`字段 ${raw.field} 缺少 value`);
        observations.push({
          field: raw.field,
          value: raw.value as SpecPageObservationRequest["value"],
          sourceQuote: raw.sourceQuote,
        });
      }

      const member: SpecPageMember = {
        category: input.member.category as CoreCategory,
        brand: input.member.brand.trim(),
        targetRawText: input.member.targetRawText.trim(),
        model: input.member.model.trim(),
        ...(typeof input.member.pageModel === "string" && input.member.pageModel.trim() !== ""
          ? { pageModel: input.member.pageModel.trim() }
          : {}),
      };
      const fetched = await fetchReadablePage(ctx, exec, input.url.trim());
      if (!fetched.ok) return fail(fetched.reason);

      const now = new Date().toISOString();
      const parsed = parseSpecPage({
        url: fetched.page.url,
        title: fetched.page.title,
        text: fetched.page.text,
        member,
        observations,
      });
      if (!parsed.ok) return fail(parsed.reason);

      const receipt = await issueSpecReceipt(
        dataRoot,
        {
          sourceUrl: fetched.page.url,
          evidence: parsed.evidence,
          contentHash: priceContentHash(fetched.page.html ?? fetched.page.text),
          member,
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
