/**
 * 金额工具（10 号契约 §1.2；20 号文档 §3.2）。
 * 全项目统一用整数「分」做存储与运算，展示层才转「元」，避免浮点误差。
 */

import type { Cents } from "./model/index.ts";

/** 分 → 元（仅展示用，禁止用返回值做存储或运算） */
export function toCny(cents: Cents): number {
  return cents / 100;
}

/** 元 → 分。必须 Math.round：如 102.99 * 100 = 10298.999… 会漏 1 分 */
export function fromCny(yuan: number): Cents {
  return Math.round(yuan * 100);
}

/** 整数分求和（无浮点误差） */
export function sumCents(xs: Cents[]): Cents {
  return xs.reduce((a, b) => a + b, 0);
}

/** 分 → 展示字符串。1029900 → "¥10299.00" */
export function formatCny(cents: Cents): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  return `${sign}¥${yuan}.${fen.toString().padStart(2, "0")}`;
}
