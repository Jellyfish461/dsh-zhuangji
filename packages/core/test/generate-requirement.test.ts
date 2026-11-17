import { describe, expect, it } from "vitest";

import { normalizeRequirement } from "../src/generate/requirement.ts";

describe("F1-04 Requirement 归一化", () => {
  it("缺预算、用途和分辨率时返回 needInput，不猜需求", () => {
    const result = normalizeRequirement({});

    expect(result.status).toBe("needInput");
    expect(result.requirement).toBeNull();
    expect(result.questions).toEqual([
      "主机预算多少？请说明是否包含显示器、键鼠等外设。",
      "这台电脑主要用来做什么？例如游戏、视频剪辑、三维制作、编程或办公。",
      "显示器目标分辨率是多少？游戏用途还需要说明目标刷新率。",
    ]);
    expect(result.issues).toEqual(["budgetCents 必须是正整数（单位：分）。"]);
  });

  it("完整需求归一化用途权重，并明确保守默认值", () => {
    const result = normalizeRequirement({
      budgetCents: 800000,
      usageWeights: { gaming: 3, streaming: 1 },
      targetResolution: "1440p",
      targetRefreshHz: 165,
    });

    expect(result.status).toBe("ready");
    expect(result.questions).toEqual([]);
    expect(result.requirement?.budgetCents).toBe(800000);
    expect(result.requirement?.budgetFlexibility).toBe("hard");
    expect(result.requirement?.usageWeights).toEqual({ gaming: 0.75, streaming: 0.25 });
    expect(result.requirement?.targetResolution).toBe("1440p");
    expect(result.requirement?.targetRefreshHz).toBe(165);
    expect(result.requirement?.constraints).toEqual({
      silent: false,
      sizeLimit: "none",
      colorTheme: "any",
      rgbEcosystem: null,
      needWifi: false,
      acceptUsed: false,
      brandAvoid: [],
      region: "CN",
    });
    expect(result.assumptions).toEqual([
      "未说明预算弹性，按硬预算处理，方案不自动超预算。",
      "未列出具体软件，按通用用途需求处理。",
      "未说明旧件复用，按不复用估算。",
      "未说明升级计划，按一次性购买处理。",
      "未说明购买时间，按当前购买处理。",
      "未说明地区，按中国大陆在售信息检索。",
    ]);
  });

  it("非法用途和非法约束进入 issues，不让坏输入静默生效", () => {
    const result = normalizeRequirement({
      budgetCents: 500000,
      usageWeights: { gaming: 1, overclocking: 1, office: -1 },
      targetResolution: "8K",
      constraints: {
        sizeLimit: "giant",
        colorTheme: "pink",
        brandAvoid: "某品牌",
      },
    });

    expect(result.status).toBe("needInput");
    expect(result.requirement).toBeNull();
    expect(result.questions).toEqual(["显示器目标分辨率是多少？游戏用途还需要说明目标刷新率。"]);
    expect(result.issues).toEqual([
      '未知用途 "overclocking"，未纳入权重。',
      "用途 office 的权重必须是大于 0 的有限数字。",
      'targetResolution 的值 "8K" 非法，必须重新确认。',
      "constraints.brandAvoid 必须是字符串数组。",
      'constraints.sizeLimit 的值 "giant" 非法，按 none 处理。',
      'constraints.colorTheme 的值 "pink" 非法，按 any 处理。',
    ]);
  });

  it("用户明确 unspecified 时接受该值，不冒充已选分辨率", () => {
    const result = normalizeRequirement({
      budgetCents: 600000,
      usageWeights: { coding: 1 },
      targetResolution: "unspecified",
    });

    expect(result.status).toBe("ready");
    expect(result.requirement?.targetResolution).toBe("unspecified");
    expect(result.requirement?.targetRefreshHz).toBeNull();
  });

  it("同样输入两次输出逐字节一致", () => {
    const input = {
      budgetCents: 1000000,
      usageWeights: { videoEditing: 2, gaming: 1 },
      targetResolution: "4K",
      software: ["DaVinci Resolve"],
      constraints: { region: "CN", acceptUsed: false },
    };

    expect(JSON.stringify(normalizeRequirement(input))).toBe(
      JSON.stringify(normalizeRequirement(input)),
    );
  });
});
