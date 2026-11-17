/** F1 生成回执的纯校验（契约 v1.13 / D6）。文件读写由插件层负责。 */

import { createHash } from "node:crypto";

import type { Build, GenerationReceipt } from "../model/index.ts";

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

/**
 * 回执绑定的是“除回执本身以外的全部 Build 内容”。
 * 任何一项改动（价格、rawText、declared、bundleId、createdAt）都会改变哈希。
 */
export function buildContentHash(build: Build): string {
  const { generationReceipt: _ignored, ...content } = build;
  return createHash("sha256").update(stableStringify(content)).digest("hex");
}

export interface GenerationReceiptCheck {
  ok: boolean;
  reason: string | null;
}

export function checkGenerationReceipt(
  build: Build,
  now: string,
): GenerationReceiptCheck {
  const receipt: GenerationReceipt | null | undefined = build.generationReceipt;
  if (!receipt) {
    return {
      ok: false,
      reason:
        "生成的配置单缺少 generationReceipt；不能把模型手工拼装的配置当成 F1 生成结果复检。",
    };
  }
  if (receipt.tool !== "zhuangji_build") {
    return { ok: false, reason: "generationReceipt.tool 不是 zhuangji_build" };
  }
  const nowMs = Date.parse(now);
  const expiresMs = Date.parse(receipt.expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(expiresMs)) {
    return { ok: false, reason: "generationReceipt 的时间字段无效" };
  }
  if (expiresMs <= nowMs) {
    return { ok: false, reason: "generationReceipt 已过期，请重新调用 zhuangji_build" };
  }
  if (buildContentHash(build) !== receipt.buildHash) {
    return {
      ok: false,
      reason: "generationReceipt 与当前配置内容不匹配；配置单被改动过，不能按生成结果复检。",
    };
  }
  return { ok: true, reason: null };
}
