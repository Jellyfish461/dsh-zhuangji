import { describe, expect, it } from "vitest";

import { formatCny, fromCny, sumCents, toCny } from "../src/money.ts";

describe("money（整数分，10 号契约 §1.2）", () => {
  it("T1：sumCents 精确求和，无浮点误差", () => {
    expect(sumCents([1029900, 379900])).toBe(1409800);
    expect(sumCents([])).toBe(0);
    expect(sumCents([1, 2, 3])).toBe(6);
  });

  it("T2：formatCny(1029900) → ¥10299.00", () => {
    expect(formatCny(1029900)).toBe("¥10299.00");
    expect(formatCny(379900)).toBe("¥3799.00");
    expect(formatCny(0)).toBe("¥0.00");
    expect(formatCny(5)).toBe("¥0.05");
    expect(formatCny(-123456)).toBe("-¥1234.56");
  });

  it("fromCny 用 Math.round 避免浮点漏分", () => {
    // 102.99 * 100 = 10298.999… ，直接截断会少 1 分
    expect(fromCny(102.99)).toBe(10299);
    expect(fromCny(10299)).toBe(1029900);
    expect(toCny(1029900)).toBe(10299);
    expect(fromCny(toCny(1029900))).toBe(1029900);
  });
});
