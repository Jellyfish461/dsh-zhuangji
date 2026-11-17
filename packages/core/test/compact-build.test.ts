/**
 * 紧凑配置单解析：降低模型手写完整 Build JSON 的语法风险。
 */

import { describe, expect, it } from "vitest";

import { parseCompactBuild } from "../src/extract/compact-build.ts";
import { validateBuildInput } from "../src/extract/validate-build.ts";
import type { Catalog } from "../src/model/index.ts";

const NOW = "2026-11-16T20:00:00+08:00";
const EMPTY_CATALOG: Catalog = {
  version: "test",
  updatedAt: NOW,
  parts: [],
  byVariantKey: new Map(),
  byId: new Map(),
};

describe("parseCompactBuild", () => {
  it("按行解析品类、原文与 declared", () => {
    const parsed = parseCompactBuild(
      [
        "cpu | Intel Core Ultra7 270K Plus 盒装 | socket=LGA1851; cores=24",
        "psu | 先马 DT650 | wattageW=650; efficiency=80Plus White; modular=none",
      ].join("\n"),
      NOW,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const items = parsed.build.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      category: "cpu",
      rawText: "Intel Core Ultra7 270K Plus 盒装",
      declared: { socket: "LGA1851", cores: 24 },
    });
    expect(items[1]).toMatchObject({
      category: "psu",
      declared: { wattageW: 650, efficiency: "80Plus White", modular: "none" },
    });
  });

  it("支持全角分隔符、数组与特殊键", () => {
    const parsed = parseCompactBuild(
      "case ｜ 七彩虹 iGame C70V ｜ supportedFormFactors=MATX,ATX; radiatorSupport=240,360; quantity=2; priceCents=59900; bundleId=b1",
      NOW,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const item = (parsed.build.items as Array<Record<string, unknown>>)[0];
    expect(item).toMatchObject({
      category: "case",
      quantity: 2,
      priceCents: 59900,
      bundleId: "b1",
      declared: {
        supportedFormFactors: ["MATX", "ATX"],
        radiatorSupport: [240, 360],
      },
    });
  });

  it("重复的数组字段合并，不静默丢掉后一个值", () => {
    const parsed = parseCompactBuild(
      "case | 七彩虹 iGame C70V 黑色 MATX/ATX | supportedFormFactors=MATX; supportedFormFactors=ATX",
      NOW,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const item = (parsed.build.items as Array<Record<string, unknown>>)[0];
    expect(item?.declared).toEqual({ supportedFormFactors: ["MATX", "ATX"] });
  });

  it("数组字段支持斜杠分隔", () => {
    const parsed = parseCompactBuild("memory | 十铨 DDR5 32G | memoryTypes=DDR4/DDR5", NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const item = (parsed.build.items as Array<Record<string, unknown>>)[0];
    expect(item?.declared).toEqual({ memoryTypes: ["DDR4", "DDR5"] });
  });

  it("重复的标量字段值不同 → 报错，不替用户选一个", () => {
    const parsed = parseCompactBuild("psu | 先马 650W | wattageW=650; wattageW=850", NOW);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors[0]?.message).toContain("wattageW");
    expect(parsed.errors[0]?.message).toContain("重复");
  });

  it("忽略空行与注释", () => {
    const parsed = parseCompactBuild(
      "# 配置单\n\ncpu | Intel i5-12400F | socket=LGA1700\n// 结束\n",
      NOW,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.build.items).toHaveLength(1);
  });

  it("忽略无品类的整机价格注记，不让价格行拖垮整份配置", () => {
    const parsed = parseCompactBuild(
      ["cpu | AMD Ryzen 5 9600X", " | 整机标价 ¥9549", ""].join("\n"),
      NOW,
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.build.items).toHaveLength(1);
  });

  it("逐行报告格式错误，不静默跳过", () => {
    const parsed = parseCompactBuild(
      ["cpu | Intel i5-12400F", "gpu 七彩虹 RTX5070", "psu | 先马 650W | priceCents=650元"].join(
        "\n",
      ),
      NOW,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.map((error) => error.line)).toEqual([2, 3]);
    expect(parsed.errors[0]?.message).toContain("格式");
    expect(parsed.errors[1]?.message).toContain("priceCents");
  });

  it("未知品类直接报错，不猜成 other", () => {
    const parsed = parseCompactBuild("graphics | 七彩虹 RTX5070", NOW);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors[0]?.message).toContain("未知品类");
  });

  it("解析结果经 validateBuildInput 规范化后没有多余诊断", () => {
    const parsed = parseCompactBuild(
      [
        "cpu | Intel Core Ultra7 270K Plus 盒装 | socket=LGA1851",
        "motherboard | 华硕 TUF GAMING B860M-PLUS WIFI | chipset=b860; formFactor=MATX",
      ].join("\n"),
      NOW,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { build, diagnostics } = validateBuildInput(parsed.build, EMPTY_CATALOG, NOW);
    expect(diagnostics).toEqual([]);
    expect(build.items).toHaveLength(2);
    expect(build.totalIsComplete).toBe(false);
    expect(build.knownTotalCents).toBe(0);
  });
});
