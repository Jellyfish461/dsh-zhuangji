/**
 * F1 路线规划使用的价格观察。
 *
 * v3.0 只接收调用方传入的轻量观察；不绑定宿主采集、审批或平台适配。
 */

export interface ReferencePriceInput {
  cents: number;
  capturedAt?: string | null;
  sourceUrl?: string | null;
  platform?: string | null;
  sourceKind?: "observation";
  sourceStatus?: "complete" | "incomplete" | "callerOnly";
  sourceQuote?: string | null;
}

export interface ValidatedReferencePrice {
  cents: number;
  capturedAt: string | null;
  sourceUrl: string | null;
  platform: string | null;
  sourceStatus: "complete" | "incomplete" | "callerOnly";
  sourceQuote: string | null;
}

function validHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateReferencePrice(
  input: unknown,
  _now: string,
): { price: ValidatedReferencePrice | null; reason: string | null } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { price: null, reason: "缺少参考价观察信息" };
  }
  const record = input as Record<string, unknown>;
  if (
    typeof record.cents !== "number" ||
    !Number.isInteger(record.cents) ||
    record.cents <= 0
  ) {
    return { price: null, reason: "参考价必须是正整数分" };
  }
  if (record.sourceKind !== undefined && record.sourceKind !== "observation") {
    return { price: null, reason: "参考价来源类型必须是 observation" };
  }
  if (
    record.sourceUrl !== undefined &&
    record.sourceUrl !== null &&
    !validHttpUrl(record.sourceUrl)
  ) {
    return { price: null, reason: "参考价页面 URL 非法" };
  }
  if (
    record.capturedAt !== undefined &&
    record.capturedAt !== null &&
    (typeof record.capturedAt !== "string" || Number.isNaN(Date.parse(record.capturedAt)))
  ) {
    return { price: null, reason: "参考价观察时间非法" };
  }
  if (record.platform !== undefined && record.platform !== null && typeof record.platform !== "string") {
    return { price: null, reason: "参考价平台必须是字符串或 null" };
  }
  if (record.sourceQuote !== undefined && record.sourceQuote !== null && typeof record.sourceQuote !== "string") {
    return { price: null, reason: "参考价逐字引用必须是字符串或 null" };
  }
  const sourceStatus =
    record.sourceStatus === "complete" ||
    record.sourceStatus === "incomplete" ||
    record.sourceStatus === "callerOnly"
      ? record.sourceStatus
      : "incomplete";
  return {
    price: {
      cents: record.cents,
      capturedAt: typeof record.capturedAt === "string" ? record.capturedAt : null,
      sourceUrl: typeof record.sourceUrl === "string" ? record.sourceUrl : null,
      platform: typeof record.platform === "string" ? record.platform : null,
      sourceStatus,
      sourceQuote: typeof record.sourceQuote === "string" ? record.sourceQuote : null,
    },
    reason: null,
  };
}
