/**
 * T-2.2：G1–G4 防静默重定向。
 * 核心用例还原 archive/08 §3.5 的实测场景：请求不存在的型号路径 →
 * ASUS 返回 200 + 静默重定向到系列列表页（不是 404）。
 */

import { describe, expect, it } from "vitest";

import { normalizeModelName, runExtractionGuards, type ExtractionGuardInput } from "../src/extract/guards.ts";

/** 一个"看起来正常"的系列列表页正文（实测被误当规格页的那类页面） */
const SERIES_LIST_PAGE = `
TUF GAMING 系列主板
筛选：芯片组 全部 B650 B650E X670E ｜ 板型 全部 ATX M-ATX
共 12 款产品
TUF GAMING B650E-PLUS WIFI  TUF GAMING B650-PLUS
`;

const REAL_SPEC_PAGE = `
ROG CROSSHAIR X870E HERO
规格参数
插槽 AMD AM5 ｜ 内存类型 DDR5, 4 x DIMM ｜ 芯片组 X870E
`;

function base(overrides: Partial<ExtractionGuardInput>): ExtractionGuardInput {
  return {
    requestUrl: "https://rog.asus.com.cn/motherboards/rog-crosshair/rog-crosshair-x870e-hero/",
    finalUrl: "https://rog.asus.com.cn/motherboards/rog-crosshair/rog-crosshair-x870e-hero/",
    targetName: "ROG CROSSHAIR X870E HERO",
    pageText: REAL_SPEC_PAGE,
    declaredModel: "ROG CROSSHAIR X870E HERO",
    extracted: { socket: "AM5", memoryType: "DDR5" },
    category: "motherboard",
    ...overrides,
  };
}

describe("G1 · 请求 URL 与最终 URL 不一致（静默重定向）", () => {
  it("实测场景：不存在的型号路径被导向系列列表页 → 拦住", () => {
    const r = runExtractionGuards(
      base({
        requestUrl:
          "https://rog.asus.com.cn/motherboards/tuf-gaming/tuf-gaming-b650e-plus-wifi/techspec/",
        finalUrl: "https://rog.asus.com.cn/motherboards-components/motherboards/tuf-gaming/",
        targetName: "TUF GAMING B650E-PLUS WIFI",
        pageText: SERIES_LIST_PAGE,
        declaredModel: null,
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.failed).toBe("G1");
    expect(r.reason).toContain("静默重定向");
  });

  it("2026-10-13 实测活例：colorful.cn 不存在路径 → 200 + 跳转 /Error/NotFound → 拦住", () => {
    const r = runExtractionGuards(
      base({
        requestUrl: "https://www.colorful.cn/service/nonexistent-page-xyz",
        finalUrl: "https://www.colorful.cn/Error/NotFound",
        targetName: "七彩虹 iGame GeForce RTX 5070 Ti",
        pageText: "页面不存在 请检查网址是否正确 返回首页",
        declaredModel: null,
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.failed).toBe("G1");
    expect(r.reason).toContain("静默重定向");
  });

  it("容忍 http→https 升级与 www. 前缀差异（不算重定向）", () => {
    const r = runExtractionGuards(
      base({ requestUrl: "http://www.rog.asus.com.cn/motherboards/rog-crosshair/rog-crosshair-x870e-hero", finalUrl: "https://rog.asus.com.cn/motherboards/rog-crosshair/rog-crosshair-x870e-hero/" }),
    );
    expect(r.checks.find((c) => c.id === "G1")?.passed).toBe(true);
  });

  it("路径尾斜杠差异不算重定向", () => {
    const r = runExtractionGuards(base({ finalUrl: base({}).finalUrl + "/" }));
    expect(r.checks.find((c) => c.id === "G1")?.passed).toBe(true);
  });
});

describe("G2 · 页面必须包含目标型号名", () => {
  it("页面正文没有目标型号 → 拦住", () => {
    const r = runExtractionGuards(base({ targetName: "ROG STRIX X870-F GAMING" }));
    expect(r.failed).toBe("G2");
    expect(r.reason).toContain("未包含目标型号名");
  });
});

describe("G3 · 型号名必须与目标精确匹配（模糊不算）", () => {
  it("页面自报「ROG CROSSHAIR X870E HERO」vs 目标「ROG CROSSHAIR X870E HERO WIFI」→ 不一致则拦", () => {
    const page = `${REAL_SPEC_PAGE}\nROG CROSSHAIR X870E HERO WIFI`;
    const r = runExtractionGuards(
      base({ targetName: "ROG CROSSHAIR X870E HERO WIFI", pageText: page, declaredModel: "ROG CROSSHAIR X870E HERO" }),
    );
    expect(r.failed).toBe("G3");
    expect(r.reason).toContain("不一致");
  });

  it("页面未自报型号名 → 拦住", () => {
    const r = runExtractionGuards(base({ declaredModel: null }));
    expect(r.failed).toBe("G3");
  });

  it("归一化后相等（大小写/空格/™）视为一致", () => {
    const r = runExtractionGuards(
      base({ targetName: "ROG Crosshair X870E  Hero™", declaredModel: "rog  crosshair x870e hero" }),
    );
    expect(r.checks.find((c) => c.id === "G3")?.passed).toBe(true);
  });
});

describe("G4 · 字段完整性下限", () => {
  it("主板只有 socket、缺内存类型 → 拦住（11 号规格原文举例）", () => {
    const r = runExtractionGuards(base({ extracted: { socket: "AM5" } }));
    expect(r.failed).toBe("G4");
    expect(r.reason).toContain("memoryType");
  });

  it("抽取结果为空 → 拦住", () => {
    const r = runExtractionGuards(base({ extracted: null }));
    expect(r.failed).toBe("G4");
  });

  it("空数组视为缺（memoryTypes: []）", () => {
    const r = runExtractionGuards(base({ extracted: { socket: "AM5", memoryType: [] } }));
    expect(r.failed).toBe("G4");
  });
});

describe("四道全过的正常路径", () => {
  it("一致 URL + 含型号 + 型号精确一致 + 字段达标 → ok，逐条留痕", () => {
    const r = runExtractionGuards(base({}));
    expect(r.ok).toBe(true);
    expect(r.failed).toBeNull();
    expect(r.checks.map((c) => c.id)).toEqual(["G1", "G2", "G3", "G4"]);
    expect(r.checks.every((c) => c.passed)).toBe(true);
  });

  it("非八大件品类（monitor）无下限要求，G4 通过", () => {
    const r = runExtractionGuards(
      base({ category: "monitor", extracted: {}, targetName: "AOC AG277UX", declaredModel: "AOC AG277UX", pageText: "AOC AG277UX 27英寸" }),
    );
    expect(r.ok).toBe(true);
  });
});

describe("normalizeModelName", () => {
  it("小写、折叠空白、去商标符号、去分隔符两侧空格", () => {
    expect(normalizeModelName("  ROG  CROSSHAIR™  X870E-HERO ")).toBe("rog crosshair x870e-hero");
  });
});
