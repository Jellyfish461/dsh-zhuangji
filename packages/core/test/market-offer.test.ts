import { describe, expect, it } from "vitest";

import {
  PRICE_MAX_AGE_HOURS,
  forbiddenPricePageReason,
  validateMarketOffer,
  validateUserConfirmedOffer,
  type MarketOfferSource,
} from "../src/generate/market.ts";

const NOW = "2026-10-22T12:00:00+08:00";

function offer(overrides: Partial<MarketOfferSource> = {}): MarketOfferSource {
  return {
    sourceId: "jd-listing",
    sourceUrl: "https://item.jd.com/100012043978.html",
    sourceQuote: "到手价 ¥2999，现货",
    authority: "S2-curated",
    priceGrade: "E2",
    platform: "jd",
    observedAt: "2026-10-22T10:00:00+08:00",
    ...overrides,
  };
}

describe("F1 实时电商报价闸", () => {
  it("接受 24 小时内的京东商品页报价", () => {
    const result = validateMarketOffer(offer(), NOW);

    expect(result.reason).toBeNull();
    expect(result.offer).toEqual({ ...offer(), sourceKind: "tool" });
  });

  it("拒绝什么值得买等非商品平台作为最终成交价", () => {
    const result = validateMarketOffer(
      { ...offer(), platform: "smzdm", sourceUrl: "https://post.smzdm.com/p/test/" },
      NOW,
    );

    expect(result.offer).toBeNull();
    expect(result.reason).toBe(
      "offer.platform 必须是京东/淘宝/天猫/拼多多/抖音商城之一；聚合站不能作为最终成交价",
    );
  });

  it("拒绝域名与平台不一致的伪商品页", () => {
    const result = validateMarketOffer(offer({ platform: "pdd" }), NOW);

    expect(result.offer).toBeNull();
    expect(result.reason).toBe("offer.sourceUrl 域名 item.jd.com 与平台 pdd 不一致");
  });

  it("拒绝超过 24 小时的旧价格", () => {
    const result = validateMarketOffer(offer({ observedAt: "2026-10-21T10:00:00+08:00" }), NOW);

    expect(PRICE_MAX_AGE_HOURS).toBe(24);
    expect(result.offer).toBeNull();
    expect(result.reason).toBe("报价已超过 24 小时，不是实时价格；请重新打开商品页采集");
  });

  it("拒绝 S3 与未来时间", () => {
    const aggregatorAuthority = validateMarketOffer(offer({ authority: "S3-aggregator" }), NOW);
    const future = validateMarketOffer(offer({ observedAt: "2026-10-22T13:00:00+08:00" }), NOW);

    expect(aggregatorAuthority.reason).toBe(
      "成交价候选只接受 S1-official / S2-curated；S3/unknown 只能作搜索线索",
    );
    expect(future.reason).toBe("offer.observedAt 不能晚于当前时间");
  });

  it("逐字引用必须真的包含价格数字", () => {
    const result = validateMarketOffer(offer({ sourceQuote: "现货充足，欢迎咨询" }), NOW);

    expect(result.offer).toBeNull();
    expect(result.reason).toBe("offer.sourceQuote 必须包含页面上的明确价格数字");
  });

  it("priceCents 与逐字引用金额不一致 → 拒绝", () => {
    const result = validateMarketOffer(offer(), NOW, 199900);

    expect(result.offer).toBeNull();
    expect(result.reason).toBe("offer.priceCents 199900 分与逐字引用中的金额不一致");
  });

  it("搜索页/店铺页不是具体商品详情页 → 拒绝", () => {
    const result = validateMarketOffer(
      offer({ sourceUrl: "https://search.jd.com/Search?keyword=5070" }),
      NOW,
    );

    expect(result.offer).toBeNull();
    expect(result.reason).toBe("offer.sourceUrl 不能是搜索结果页");
  });

  it("用户确认价不要求页面逐字引用，但必须带商品链接和确认时间", () => {
    const accepted = validateUserConfirmedOffer(
      {
        userConfirmed: true,
        platform: "jd",
        sourceUrl: "https://item.jd.com/100012043978.html",
        observedAt: "2026-10-22T11:00:00+08:00",
      } as unknown,
      NOW,
    );

    expect(accepted.reason).toBeNull();
    expect(accepted.offer?.sourceKind).toBe("user");
    expect(accepted.offer?.authority).toBe("unknown");
    expect(accepted.offer?.sourceQuote).toBe("用户确认价（用户未提供页面逐字引用）");

    const missingLink = validateUserConfirmedOffer(
      {
        userConfirmed: true,
        platform: "jd",
        observedAt: "2026-10-22T11:00:00+08:00",
      } as unknown,
      NOW,
    );
    expect(missingLink.offer).toBeNull();
    expect(missingLink.reason).toBe("用户确认价必须带商品链接");
  });

  it("用户确认价也必须落在商品详情页且未过期", () => {
    const searchPage = validateUserConfirmedOffer(
      {
        userConfirmed: true,
        platform: "jd",
        sourceUrl: "https://search.jd.com/Search?keyword=5070",
        observedAt: "2026-10-22T11:00:00+08:00",
      } as unknown,
      NOW,
    );
    const stale = validateUserConfirmedOffer(
      {
        userConfirmed: true,
        platform: "jd",
        sourceUrl: "https://item.jd.com/100012043978.html",
        observedAt: "2026-10-21T11:00:00+08:00",
      } as unknown,
      NOW,
    );

    expect(searchPage.offer).toBeNull();
    expect(searchPage.reason).toContain("具体商品详情页");
    expect(stale.offer).toBeNull();
    expect(stale.reason).toBe("用户确认价已超过 24 小时；请重新确认当前到手价");
  });

  it("本机/内网地址不能签发价格回执", () => {
    expect(forbiddenPricePageReason("http://127.0.0.1:8765/gpu")).toBe(
      "sourceUrl 不能是本机/内网地址；价格回执只接受公开页面",
    );
    expect(forbiddenPricePageReason("http://192.168.1.10/price")).toBe(
      "sourceUrl 不能是本机/内网地址；价格回执只接受公开页面",
    );
    expect(forbiddenPricePageReason("http://localhost/gpu")).toBe(
      "sourceUrl 不能是本机/内网地址；价格回执只接受公开页面",
    );
  });

});
