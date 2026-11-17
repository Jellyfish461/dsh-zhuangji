import { describe, expect, it } from "vitest";

import { inferSpecAuthority, parseSpecPage } from "../src/catalog/spec-page.ts";

function request(overrides: Record<string, unknown> = {}) {
  return {
    url: "https://www.amd.com/zh-cn/products/processors/desktops/ryzen/9000-series/amd-ryzen-5-9600x.html",
    title: "AMD 锐龙 5 9600X 处理器",
    text: [
      "AMD 锐龙 5 9600X 处理器",
      "热设计功耗（TDP）：65W",
      "默认 TDP：65W",
      "处理器核心数量：6",
    ].join("\n"),
    member: {
      category: "cpu" as const,
      brand: "AMD",
      targetRawText: "AMD 锐龙 5 9600X",
      model: "AMD 锐龙 5 9600X",
    },
    observations: [
      {
        field: "tdpW",
        value: 65,
        sourceQuote: "热设计功耗（TDP）：65W",
      },
      {
        field: "cores",
        value: 6,
        sourceQuote: "处理器核心数量：6",
      },
    ],
    ...overrides,
  };
}

describe("规格页证据解析", () => {
  it("官网单型号页 + 正文引用 → S1 规格证据", () => {
    const result = parseSpecPage(request());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.authority).toBe("S1-official");
    expect(result.evidence.sourceId).toBe("www.amd.com");
    expect(result.evidence.observations).toEqual([
      { field: "tdpW", value: 65, sourceQuote: "热设计功耗（TDP）：65W" },
      { field: "cores", value: 6, sourceQuote: "处理器核心数量：6" },
    ]);
  });

  it("权威等级由域名决定：ZOL 不能被声明成 S1", () => {
    const result = parseSpecPage(
      request({
        url: "https://detail.zol.com.cn/2131/2130998/param.shtml",
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.authority).toBe("S3-aggregator");
    expect(inferSpecAuthority(new URL("https://evil.example/amd.com"))).toBe("unknown");
  });

  it("标题与目标型号不符 → 拒绝", () => {
    const result = parseSpecPage(request({ title: "CPU 参数汇总" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("页面标题未包含目标型号");
  });

  it("引用被模型改写、实际页面没有原文 → 拒绝", () => {
    const result = parseSpecPage(
      request({
        observations: [
          {
            field: "tdpW",
            value: 65,
            sourceQuote: "TDP 约为 65 瓦",
          },
        ],
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("未出现在实际抓取正文中");
  });

  it("页面写 M-ATX 时不能证明 ATX", () => {
    const result = parseSpecPage(
      request({
        url: "https://www.jonsbo.com/products/D31MESHbanhei.html",
        title: "乔思伯 D31 MESH 机箱",
        text: "乔思伯 D31 MESH 机箱 主板支持：ITX / DTX / M-ATX",
        member: {
          category: "case" as const,
          brand: "乔思伯",
          targetRawText: "乔思伯 D31 MESH 机箱",
          model: "乔思伯 D31 MESH 机箱",
        },
        observations: [
          {
            field: "supportedFormFactors",
            value: ["ATX"],
            sourceQuote: "主板支持：ITX / DTX / M-ATX",
          },
        ],
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("未包含目标值");
  });

  it("页面是 RTX 5070 Ti 时不能用更短的 RTX 5070 标题/回执冒充", () => {
    const result = parseSpecPage(
      request({
        url: "https://www.asus.com/motherboards-components/graphics-cards/tuf-gaming/",
        title: "ASUS TUF RTX 5070 Ti 显卡",
        text: "ASUS TUF RTX 5070 Ti 显卡 长度：340mm",
        member: {
          category: "gpu" as const,
          brand: "华硕",
          targetRawText: "华硕 TUF RTX 5070 Ti 显卡",
          model: "TUF RTX 5070 Ti",
          pageModel: "TUF RTX 5070",
        },
        observations: [{ field: "lengthMm", value: 340, sourceQuote: "长度：340mm" }],
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("页面标题未包含目标型号");
  });

  it("真实瀚铠页面：型号夹容量、带单位尺寸、8 pin x 3 都能规范化", () => {
    const result = parseSpecPage({
      url: "https://www.vastarmor.com/product/rx9070xt-alloy",
      title: "瀚铠 VASTARMOR RX 9070 XT 超合金 16GB 显卡",
      text: [
        "瀚铠 VASTARMOR RX 9070 XT 超合金 16GB 显卡",
        "显存大小 16 GB",
        "显卡尺寸 59.4 x 134 x 326.66 mm",
        "供电接口 8 pin x 3",
      ].join("\n"),
      member: {
        category: "gpu" as const,
        brand: "瀚铠",
        targetRawText: "瀚铠 RX9070XT 16G 超合金",
        model: "RX 9070 XT 超合金",
      },
      observations: [
        { field: "vramGb", value: "16 GB", sourceQuote: "显存大小 16 GB" },
        {
          field: "lengthMm",
          value: 326.66,
          sourceQuote: "显卡尺寸 59.4 x 134 x 326.66 mm",
        },
        {
          field: "powerConnectors",
          value: "8 pin x 3",
          sourceQuote: "供电接口 8 pin x 3",
        },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.observations).toEqual([
      { field: "vramGb", value: 16, sourceQuote: "显存大小 16 GB" },
      {
        field: "lengthMm",
        value: 326.66,
        sourceQuote: "显卡尺寸 59.4 x 134 x 326.66 mm",
      },
      {
        field: "powerConnectors",
        value: ["8pin x 3"],
        sourceQuote: "供电接口 8 pin x 3",
      },
    ]);
  });

  it("页面写 326.66mm 时不能用 326 或 327 冒充精确长度", () => {
    const result = parseSpecPage(
      request({
        text: "AMD 锐龙 5 9600X 处理器 尺寸：326.66mm",
        observations: [
          { field: "lengthMm", value: 326, sourceQuote: "尺寸：326.66mm" },
        ],
        member: {
          category: "gpu" as const,
          brand: "瀚铠",
          targetRawText: "AMD 锐龙 5 9600X 处理器",
          model: "AMD 锐龙 5 9600X",
        },
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("未包含目标值");
    expect(result.reason).toContain("326.66");
  });

  it("容量插在型号中间也不能放行更具体的 Ti 后缀", () => {
    const result = parseSpecPage({
      url: "https://www.asus.com/motherboards-components/graphics-cards/tuf-gaming/",
      title: "ASUS TUF RTX 5070 16G Ti 显卡",
      text: "ASUS TUF RTX 5070 16G Ti 显卡 长度：340mm",
      member: {
        category: "gpu" as const,
        brand: "华硕",
        targetRawText: "华硕 TUF RTX 5070 显卡",
        model: "TUF RTX 5070",
        pageModel: "TUF RTX 5070",
      },
      observations: [{ field: "lengthMm", value: 340, sourceQuote: "长度：340mm" }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("页面标题未包含目标型号");
  });

  it("搜索页与本机地址在抓取前拒绝", () => {
    const search = parseSpecPage(request({ url: "https://www.google.com/search?q=9600X+spec" }));
    const local = parseSpecPage(request({ url: "http://127.0.0.1/spec" }));

    expect(search.ok).toBe(false);
    expect(local.ok).toBe(false);
    if (!search.ok) expect(search.reason).toContain("搜索结果页");
    if (!local.ok) expect(local.reason).toContain("规格回执只接受公开页面");
  });
});
