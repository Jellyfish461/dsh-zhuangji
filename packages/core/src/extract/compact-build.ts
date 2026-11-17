/**
 * 工具侧紧凑配置单解析（F3/F2 入参适配）。
 *
 * 动机：让模型直接产出完整 Build JSON 时字段多、嵌套深，容易生成非法 JSON；
 * 本解析器只要求 `品类 | 原文 | 字段=值; 字段=值`，其余字段由
 * `validateBuildInput` 确定性补齐。它不改变领域契约，只降低工具入参的语法负担。
 */

import {
  SPEC_NUMBER_ARRAY_FIELDS,
  SPEC_STRING_ARRAY_FIELDS,
} from "../catalog/spec-observations.ts";
import type { Category } from "../model/index.ts";

const CATEGORIES = new Set<string>([
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
  "monitor",
  "keyboard_mouse",
  "fan",
  "os",
  "other",
]);

export interface CompactBuildError {
  /** 1-based 行号；0 表示整体错误 */
  line: number;
  message: string;
}

export type CompactBuildParseResult =
  { ok: true; build: Record<string, unknown> } | { ok: false; errors: CompactBuildError[] };

function splitList(raw: string): string[] {
  return raw
    .replace(/^\[|\]$/g, "")
    .split(/[,，、/]/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function parseDeclaredValue(
  key: string,
  raw: string,
): { ok: true; value: string | number | boolean | string[] | number[] } | { ok: false } {
  const text = raw.trim();
  if (text === "true") return { ok: true, value: true };
  if (text === "false") return { ok: true, value: false };
  if (/^-?\d+$/.test(text)) return { ok: true, value: Number.parseInt(text, 10) };
  if (/^-?\d+\.\d+$/.test(text)) return { ok: true, value: Number.parseFloat(text) };
  if (SPEC_STRING_ARRAY_FIELDS.has(key)) {
    return { ok: true, value: splitList(text) };
  }
  if (SPEC_NUMBER_ARRAY_FIELDS.has(key)) {
    const parts = splitList(text);
    if (parts.length === 0) return { ok: false };
    const values = parts.map((part) => Number(part));
    if (values.some((value) => !Number.isFinite(value))) return { ok: false };
    return { ok: true, value: values };
  }
  return { ok: true, value: text };
}

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number.parseInt(raw.trim(), 10);
  return value > 0 ? value : null;
}

/**
 * 把紧凑文本解析为 Build 输入对象。
 *
 * 格式（每行一件，空行与 `#` 注释忽略）：
 *   `cpu | Intel Core Ultra7 270K Plus 盒装 | socket=LGA1851`
 *   `psu | 先马 DT650 | wattageW=650; efficiency=80Plus White`
 *
 * 第三段支持特殊键：`quantity` / `partId` / `priceCents` / `bundleId`；
 * 其余键进入 `declared`，由 `validateBuildInput` 按品类白名单过滤。
 */
export function parseCompactBuild(text: string, now: string): CompactBuildParseResult {
  const lines = text.split(/\r?\n/);
  const errors: CompactBuildError[] = [];
  const items: Array<Record<string, unknown>> = [];

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("//")) return;
    const parts = line.split(/\s*[|｜]\s*/);
    // 配置单末尾常见单独一行“价格/标价”，没有品类也不属于配件。
    // 它不能作为 BuildItem，但也不应让整份配置解析失败。
    if (
      parts.length >= 2 &&
      parts[0].trim() === "" &&
      /(?:[¥￥]\s*\d|(?:价格|标价|到手价|套餐价|整机价)|priceCents)/i.test(line)
    ) {
      return;
    }
    if (parts.length < 2 || parts.length > 3) {
      errors.push({
        line: index + 1,
        message: "格式应为 `品类 | 原文 | 字段=值; 字段=值`（第三段可省略）",
      });
      return;
    }
    const category = parts[0].trim().toLowerCase();
    const rawText = parts[1].trim();
    if (!CATEGORIES.has(category)) {
      errors.push({
        line: index + 1,
        message: `未知品类「${parts[0].trim()}」；可用：${[...CATEGORIES].join("/")}`,
      });
      return;
    }
    if (rawText === "") {
      errors.push({ line: index + 1, message: "原文（第二段）不能为空" });
      return;
    }

    let quantity = 1;
    let quantitySet = false;
    let partId: string | null = null;
    let partIdSet = false;
    let priceCents: number | null = null;
    let priceCentsSet = false;
    let bundleId: string | null = null;
    let bundleIdSet = false;
    const declared: Record<string, string | number | boolean | string[] | number[]> = {};

    if (parts.length === 3) {
      const pairs = parts[2]
        .split(/[;；]/)
        .map((pair) => pair.trim())
        .filter((pair) => pair !== "");
      for (const pair of pairs) {
        const eq = pair.indexOf("=");
        if (eq <= 0) {
          errors.push({
            line: index + 1,
            message: `字段「${pair}」应为 key=value`,
          });
          return;
        }
        const key = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (key === "quantity") {
          const parsed = parsePositiveInt(value);
          if (parsed === null) {
            errors.push({ line: index + 1, message: `quantity 必须是正整数：${value}` });
            return;
          }
          if (quantitySet && quantity !== parsed) {
            errors.push({
              line: index + 1,
              message: `quantity 重复且值不同：${quantity} / ${parsed}`,
            });
            return;
          }
          quantity = parsed;
          quantitySet = true;
          continue;
        }
        if (key === "partId") {
          if (value === "") {
            errors.push({ line: index + 1, message: "partId 不能为空；未知就省略" });
            return;
          }
          if (partIdSet && partId !== value) {
            errors.push({ line: index + 1, message: `partId 重复且值不同：${partId} / ${value}` });
            return;
          }
          partId = value;
          partIdSet = true;
          continue;
        }
        if (key === "priceCents") {
          const parsed = parsePositiveInt(value);
          if (parsed === null) {
            errors.push({
              line: index + 1,
              message: `priceCents 必须是正整数「分」：${value}（不要写元，不要写 0）`,
            });
            return;
          }
          if (priceCentsSet && priceCents !== parsed) {
            errors.push({
              line: index + 1,
              message: `priceCents 重复且值不同：${priceCents} / ${parsed}`,
            });
            return;
          }
          priceCents = parsed;
          priceCentsSet = true;
          continue;
        }
        if (key === "bundleId") {
          if (value === "") {
            errors.push({ line: index + 1, message: "bundleId 不能为空" });
            return;
          }
          if (bundleIdSet && bundleId !== value) {
            errors.push({
              line: index + 1,
              message: `bundleId 重复且值不同：${bundleId} / ${value}`,
            });
            return;
          }
          bundleId = value;
          bundleIdSet = true;
          continue;
        }
        const parsed = parseDeclaredValue(key, value);
        if (!parsed.ok) {
          errors.push({
            line: index + 1,
            message: `字段 ${key} 的值无法解析：${value}`,
          });
          return;
        }
        const previous = declared[key];
        if (previous === undefined) {
          declared[key] = parsed.value;
          continue;
        }
        if (Array.isArray(previous) && Array.isArray(parsed.value)) {
          declared[key] = [...new Set([...previous, ...parsed.value])] as string[] | number[];
          continue;
        }
        if (previous === parsed.value) continue;
        errors.push({
          line: index + 1,
          message: `字段 ${key} 重复且值不同：${JSON.stringify(previous)} / ${JSON.stringify(parsed.value)}`,
        });
        return;
      }
    }

    items.push({
      category: category as Category,
      quantity,
      partId,
      rawText,
      matchConfidence: partId === null ? "none" : "low",
      matchCandidates: [],
      priceCents,
      priceRefs: [],
      ...(bundleId !== null ? { bundleId } : {}),
      ...(Object.keys(declared).length > 0 ? { declared } : {}),
    });
  });

  if (errors.length > 0) return { ok: false, errors };
  if (items.length === 0) {
    return { ok: false, errors: [{ line: 0, message: "没有解析到任何配件行" }] };
  }
  return {
    ok: true,
    build: {
      id: `compact-${now}`,
      items,
      budgetStatus: "unknown",
      origin: { kind: "userText", rawText: text, label: null },
      createdAt: now,
    },
  };
}
