import { describe, expect, it } from "vitest";

import { containsModelText } from "../src/catalog/text-match.ts";

describe("型号文本匹配", () => {
  it("允许容量片段插在型号中间", () => {
    expect(
      containsModelText("瀚铠 VASTARMOR RX 9070 XT 16GB 超合金 显卡", "RX 9070 XT 超合金"),
    ).toBe(true);
    expect(containsModelText("瀚铠 RX9070XT 16G 超合金", "RX 9070 XT 超合金")).toBe(true);
  });

  it("不能跳过型号版本词冒充另一张卡", () => {
    expect(containsModelText("RX 9070 GRE 超合金 显卡", "RX 9070 超合金")).toBe(false);
    expect(containsModelText("RTX 5070 Ti 超合金 显卡", "RTX 5070 超合金")).toBe(false);
  });

  it("型号后缀仍然硬拦：5070 不能命中 5070 Ti", () => {
    expect(containsModelText("RTX 5070 Ti 显卡", "RTX 5070")).toBe(false);
    expect(containsModelText("RTX 5070 16G Ti 显卡", "RTX 5070")).toBe(false);
  });
});
