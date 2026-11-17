/**
 * 契约 v1.13 / D5：价格页证据解析。
 *
 * 锁定四件事：只接受单型号页面、标题/日期/引用来自页面本身、型号与价格必须
 * 同段、抓不到证据就拒绝——不允许补日期或改引用。
 */

import { describe, expect, it } from "vitest";

import { parsePricePage } from "../src/generate/price-page.ts";

const NOW = "2026-11-16T12:00:00+08:00";

function product(overrides: Record<string, unknown> = {}) {
  return {
    url: "https://item.jd.com/100012043978.html",
    title: "华硕 TUF GeForce RTX 5070 Ti 16G 显卡",
    text: "2026-11-16 华硕 TUF GeForce RTX 5070 Ti 16G 显卡 到手价 ¥6999 现货",
    kind: "product" as const,
    members: [{ category: "gpu" as const, brand: "ASUS", model: "RTX 5070 Ti 16G" }],
    priceCents: 699900,
    now: NOW,
    ...overrides,
  };
}

function estimate(overrides: Record<string, unknown> = {}) {
  return {
    url: "https://post.smzdm.com/p/example-daily-price/",
    title: "RTX 5070 Ti 显卡行情",
    text: "RTX 5070 Ti 2026-11-15 行情价 6500–6800 元",
    kind: "estimate" as const,
    members: [{ category: "gpu" as const, brand: "NVIDIA", model: "RTX 5070 Ti" }],
    estimatedMinCents: 650000,
    estimatedMaxCents: 680000,
    now: NOW,
    ...overrides,
  };
}

describe("价格页证据解析（契约 v1.13 / D5）", () => {
  it("京东单型号商品页：标题、引用、价格同段 → 签发证据", () => {
    const result = parsePricePage(product());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.sourceTitle).toBe("华硕 TUF GeForce RTX 5070 Ti 16G 显卡");
    expect(result.evidence.sourceQuote).toBe(
      "2026-11-16 华硕 TUF GeForce RTX 5070 Ti 16G 显卡 到手价 ¥6999 现货",
    );
    expect(result.evidence.publishedAt).toBe("2026-11-16T00:00:00+08:00");
    expect(result.evidence.priceMinCents).toBe(699900);
    expect(result.evidence.priceMaxCents).toBe(699900);
    expect(result.evidence.platform).toBe("jd");
  });

  it("商品页引用里没有目标价格 → 拒绝", () => {
    const result = parsePricePage(product({ priceCents: 649900 }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("页面正文中找不到同时包含完整型号与目标价格的连续原文");
  });

  it("商品页没有可见日期 → 拒绝，不用抓取时刻冒充", () => {
    const result = parsePricePage(
      product({
        text: "华硕 TUF GeForce RTX 5070 Ti 16G 显卡 到手价 ¥6999 现货",
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("没有可见日期");
  });

  it("商品页日期超过 24 小时 → 拒绝", () => {
    const result = parsePricePage(
      product({
        text: "2026-11-01 华硕 TUF GeForce RTX 5070 Ti 16G 显卡 到手价 ¥6999 现货",
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("超过 24 小时");
  });

  it("横评/多型号标题 → 拒绝", () => {
    const result = parsePricePage(product({ title: "RTX 5070 Ti 与 RTX 5080 横评对比" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("多型号");
  });

  it("标题不含该完整型号 → 拒绝", () => {
    const result = parsePricePage(product({ title: "今日显卡行情汇总" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("单型号");
  });

  it("配置器/装机单链接 → 拒绝", () => {
    const result = parsePricePage(
      product({ url: "https://zj.zol.com.cn/diy/detail/123.html" }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("配置器/装机单");
  });

  it("电商链接不是具体商品详情页 → 拒绝", () => {
    const result = parsePricePage(product({ url: "https://search.jd.com/Search?keyword=5070" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("搜索结果页");
  });

  it("行情页：型号、日期、价格同段 → 签发证据", () => {
    const result = parsePricePage(estimate());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.publishedAt).toBe("2026-11-15T00:00:00+08:00");
    expect(result.evidence.priceMinCents).toBe(650000);
    expect(result.evidence.priceMaxCents).toBe(680000);
  });

  it("日期与价格不在同一段 → 拒绝（不补日期）", () => {
    const result = parsePricePage(
      estimate({
        text: "更新时间 2026-11-15\nRTX 5070 Ti 行情价 6500–6800 元",
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("同一段");
  });

  it("引用中的价格区间与请求区间不一致 → 拒绝", () => {
    const result = parsePricePage(estimate({ estimatedMinCents: 640000 }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("同一段");
  });

  it("没有可见正文 → 拒绝", () => {
    const result = parsePricePage(estimate({ text: "   " }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("抓取页面没有正文，不能签发价格回执");
  });
});
