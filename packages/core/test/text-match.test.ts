import { describe, expect, it } from "vitest";

import { containsModelText, modelsMatch } from "../src/catalog/text-match.ts";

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

  it("商标符号 ™/® 不阻断官方页面的型号匹配", () => {
    expect(
      containsModelText(
        "Intel® Core™ i5 processor 14600K (24M Cache, up to 5.30 GHz)",
        "Core i5 processor 14600K",
      ),
    ).toBe(true);
    expect(containsModelText("AMD Ryzen™ 5 7600 Processors", "Ryzen 5 7600")).toBe(true);
  });

  it("显式型号匹配允许品牌前缀与短型号，但不跳过版本后缀", () => {
    expect(modelsMatch("Ryzen 7 9700X", "AMD Ryzen 7 9700X")).toBe(true);
    expect(modelsMatch("A3", "Lian Li A3")).toBe(true);
    expect(modelsMatch("A3", "Lian Li A3 16GB")).toBe(true);
    expect(modelsMatch("A3", "Lian Li A3 Pro")).toBe(false);
    expect(modelsMatch("RTX", "ASUS RTX 5070")).toBe(false);
    expect(modelsMatch("RTX 5070", "RTX 5070 Ti")).toBe(false);
  });
});
