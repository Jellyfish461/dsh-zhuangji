import { describe, expect, it } from "vitest";

import type {
  DeclaredSpecs,
  ObservedOffer,
  Requirement,
  StatelessBuild,
  StatelessBuildItem,
} from "../src/model/index.ts";
import {
  auditStatelessBuild,
  buildStatelessRoutes,
  compareStatelessBuilds,
} from "../src/stateless/index.ts";

const TS = "2026-12-17T10:00:00.000Z";
const OPTIONS = { now: TS };

const REQUIREMENT: Requirement = {
  budgetCents: 800000,
  budgetFlexibility: "hard",
  usageWeights: { gaming: 1 },
  targetResolution: "1440p",
  targetRefreshHz: 165,
  software: [],
  reuseCategories: [],
  upgradeIntent: "oneShot",
  timeWindow: "buyNow",
  constraints: {
    silent: false,
    sizeLimit: "none",
    colorTheme: "any",
    rgbEcosystem: null,
    needWifi: false,
    acceptUsed: false,
    brandAvoid: [],
    region: "CN",
  },
};

function offer(
  model: string,
  priceCents: number,
  specs: DeclaredSpecs,
  sourceQuote: string,
  overrides: Partial<ObservedOffer> = {},
): ObservedOffer {
  return {
    platform: "jd",
    store: "JD自营",
    url: `https://item.jd.com/${encodeURIComponent(model)}.html`,
    model,
    sku: null,
    priceCents,
    stock: "inStock",
    specs,
    sourceQuote,
    observedAt: TS,
    ...overrides,
  };
}

function item(
  category: StatelessBuildItem["category"],
  rawText: string,
  brand: string,
  model: string,
  priceCents: number,
  specs: DeclaredSpecs,
  quote: string,
): StatelessBuildItem {
  return {
    category,
    quantity: 1,
    rawText,
    brand,
    model,
    specs: {},
    offers: [offer(model, priceCents, specs, quote)],
    priceCents: null,
    bundleId: null,
  };
}

function goodItems(): StatelessBuildItem[] {
  return [
    item(
      "cpu",
      "AMD Ryzen 7 9700X 处理器",
      "AMD",
      "Ryzen 7 9700X",
      150000,
      {
        socket: "AM5",
        cores: 8,
        threads: 16,
        tdpW: 120,
        hasIgpu: true,
        memoryTypes: ["DDR5"],
        generation: "Zen5",
      },
      "AMD Ryzen 7 9700X：AM5 插槽，8 核 16 线程，TDP 120W，支持 DDR5，内置核显 Zen5，售价 1500 元",
    ),
    item(
      "gpu",
      "RTX 5070 显卡",
      "NVIDIA",
      "RTX 5070",
      320000,
      {
        chipset: "RTX 5070",
        vramGb: 12,
        lengthMm: 300,
        thicknessSlots: 2,
        powerConnectors: ["8pin", "8pin"],
        tdpW: 250,
      },
      "RTX 5070 显卡：12GB 显存，长度 300mm，厚度 2 槽，TDP 250W，8pin 8pin 供电，售价 3200 元",
    ),
    item(
      "motherboard",
      "ASUS B650M 主板",
      "ASUS",
      "B650M",
      70000,
      {
        socket: "AM5",
        chipset: "B650",
        formFactor: "MATX",
        memoryType: "DDR5",
        memorySlots: 4,
        m2Slots: 2,
        hasFrontUsbC: true,
      },
      "ASUS B650M 主板：AM5 插槽，B650 芯片组，MATX 板型，DDR5 内存，4 个内存插槽，2 个 M.2 插槽，支持 USB-C，售价 700 元",
    ),
    item(
      "memory",
      "Kingston FURY DDR5 32GB 内存",
      "Kingston",
      "FURY DDR5 32GB",
      60000,
      {
        memoryType: "DDR5",
        totalCapacityGb: 32,
        kitCount: 2,
        perStickGb: 16,
        speedMts: 6000,
        casLatency: 30,
      },
      "Kingston FURY DDR5 32GB（16GB x 2）：DDR5，总容量 32GB，2 条，单条 16GB，6000MT/s，CL30，售价 600 元",
    ),
    item(
      "storage",
      "Kingston NV3 1TB SSD",
      "Kingston",
      "NV3 1TB",
      50000,
      {
        interface: "NVMe",
        capacityGb: 1000,
        pcieVersion: 4,
      },
      "Kingston NV3 1TB NVMe SSD：接口 NVMe，容量 1000GB，PCIe 4.0，售价 500 元",
    ),
    item(
      "psu",
      "Seasonic FOCUS GX-750 电源",
      "Seasonic",
      "FOCUS GX-750",
      60000,
      {
        wattageW: 750,
        efficiency: "80Plus Gold",
        modular: "full",
        lengthMm: 150,
        connectors: ["8pin", "8pin", "8pin"],
      },
      "Seasonic FOCUS GX-750：额定 750W，80Plus Gold 金牌，全模组，长度 150mm，8pin 8pin 8pin 接口，售价 600 元",
    ),
    item(
      "cooler",
      "DeepCool AK620 风冷散热器",
      "DeepCool",
      "AK620",
      35000,
      {
        type: "air",
        tdpRatingW: 220,
        heightMm: 150,
        supportedSockets: ["AM5"],
      },
      "DeepCool AK620 风冷散热器：风冷，解热能力 220W，高度 150mm，支持 AM5，售价 350 元",
    ),
    item(
      "case",
      "Lian Li A3 MATX 机箱",
      "Lian Li",
      "A3",
      25000,
      {
        supportedFormFactors: ["ATX", "MATX", "ITX"],
        maxGpuLengthMm: 350,
        maxCoolerHeightMm: 170,
        radiatorSupport: [240, 360],
        includedFans: 3,
      },
      "Lian Li A3 MATX 机箱：支持 ATX MATX ITX，显卡限长 350mm，散热限高 170mm，支持 240 360 冷排，含 3 个风扇，售价 250 元",
    ),
  ];
}

describe("V3 无状态体检 zhuangji_audit", () => {
  it("完整有来源配置输出 H=0、准确合计和合并后的规格数据", () => {
    const output = auditStatelessBuild(
      { build: { id: "good", items: goodItems() }, requirement: REQUIREMENT },
      OPTIONS,
    );

    expect(output.ok).toBe(true);
    expect(output.status).toBe("ok");
    expect(output.inputErrors).toEqual([]);
    expect(output.data.violationGroups.hard).toEqual([]);
    expect(output.data.price).toMatchObject({
      knownTotalCents: 770000,
      totalIsComplete: true,
      missingPriceItemIndexes: [],
    });
    expect(output.data.budget.budgetStatus).toBe("feasible");
    expect(output.data.items[0]?.specs).toMatchObject({
      socket: "AM5",
      cores: 8,
      threads: 16,
      tdpW: 120,
    });
    expect(output.data.items[7]?.specs).toMatchObject({
      maxGpuLengthMm: 350,
      maxCoolerHeightMm: 170,
    });
    expect(output.evidence.unverified).toEqual([]);
  });

  it("缺规格时保留缺口，同时把调用方声明的规格投影到数据层", () => {
    const partial: StatelessBuildItem = {
      category: "cpu",
      quantity: 1,
      rawText: "AMD Ryzen 7 9700X",
      brand: "AMD",
      model: "Ryzen 7 9700X",
      specs: { socket: "AM5", cores: 8 },
      offers: [offer("Ryzen 7 9700X", 150000, {}, "售价 1500 元")],
      priceCents: null,
      bundleId: null,
    };

    const output = auditStatelessBuild(
      { build: { id: "partial", items: [partial] } },
      OPTIONS,
    );

    expect(output.status).toBe("ok");
    expect(output.data.items[0]?.specs).toEqual({ socket: "AM5", cores: 8 });
    expect(output.gaps.some((gap) => gap.kind === "specMissing")).toBe(true);
    expect(output.gaps.some((gap) => gap.kind === "incompleteObservation")).toBe(true);
    expect(output.conclusion.verdict).toContain("缺口");
  });

  it("非法金额、品类外字段和未知字段给出精确路径", () => {
    const output = auditStatelessBuild(
      {
        build: {
          items: [
            {
              category: "cpu",
              rawText: "测试 CPU",
              priceCents: -1,
              specs: { wattageW: 500 },
              badField: true,
              offers: [],
            },
          ],
        },
      },
      OPTIONS,
    );

    expect(output.status).toBe("invalid");
    expect(output.ok).toBe(false);
    const byPath = new Map(
      output.inputErrors.map((entry) => [entry.path, entry.code]),
    );
    expect(byPath.get("build.items[0].priceCents")).toBe("amount");
    expect(byPath.get("build.items[0].specs.wattageW")).toBe("field");
    expect(byPath.get("build.items[0].badField")).toBe("field");
  });

  it("非法 Requirement 字段使体检返回 invalid 并保留精确路径", () => {
    const output = auditStatelessBuild(
      {
        build: { id: "bad-requirement", items: goodItems() },
        requirement: {
          ...REQUIREMENT,
          budgetCents: "800000",
          budgetFlexibility: "annual",
        },
      },
      OPTIONS,
    );

    expect(output.ok).toBe(false);
    expect(output.status).toBe("invalid");
    expect(output.inputErrors).toEqual([
      {
        path: "requirement.budgetCents",
        code: "amount",
        message: expect.any(String),
      },
      {
        path: "requirement.budgetFlexibility",
        code: "enum",
        message: expect.any(String),
      },
    ]);
  });

  it("价格引用按独立金额匹配，不接受子串或小数截断", () => {
    const base: StatelessBuildItem = {
      category: "cpu",
      quantity: 1,
      rawText: "AMD Ryzen 7 9700X",
      brand: "AMD",
      model: "Ryzen 7 9700X",
      specs: {},
      offers: [],
      priceCents: null,
      bundleId: null,
    };
    const auditQuote = (sourceQuote: string) =>
      auditStatelessBuild(
        {
          build: {
            items: [
              {
                ...base,
                offers: [
                  offer("Ryzen 7 9700X", 150000, {}, `AMD Ryzen 7 9700X ${sourceQuote}`),
                ],
              },
            ],
          },
        },
        OPTIONS,
      );

    for (const quote of ["售价 15000 元", "售价 1500.5 元"]) {
      const output = auditQuote(quote);
      expect(output.evidence.unverified).toEqual([
        expect.objectContaining({
          itemIndex: 0,
          field: "priceCents",
          value: 150000,
          reason: "sourceQuote 未包含被引用的金额",
        }),
      ]);
    }

    expect(auditQuote("售价 1,500.00 元").evidence.unverified).toEqual([]);
  });

  it("搜索页 URL 不能作为完整价格与规格来源", () => {
    const output = auditStatelessBuild(
      {
        build: {
          items: [
            {
              category: "cpu",
              quantity: 1,
              rawText: "AMD Ryzen 7 9700X",
              brand: "AMD",
              model: "Ryzen 7 9700X",
              specs: {},
              offers: [
                offer(
                  "Ryzen 7 9700X",
                  150000,
                  { socket: "AM5" },
                  "AMD Ryzen 7 9700X：AM5 插槽，售价 1500 元",
                  { url: "https://search.jd.com/Search?keyword=9700x" },
                ),
              ],
              priceCents: null,
              bundleId: null,
            },
          ],
        },
      },
      OPTIONS,
    );

    expect(output.evidence.unverified).toHaveLength(2);
    expect(output.evidence.unverified[0]).toMatchObject({
      field: "priceCents",
      value: 150000,
      reason: expect.stringContaining("搜索结果页"),
    });
    expect(output.evidence.unverified[1]).toMatchObject({
      field: "socket",
      value: "AM5",
      reason: expect.stringContaining("搜索结果页"),
    });
  });

  it("报价观察型号不一致时不采用其价格与规格", () => {
    const base: StatelessBuildItem = {
      category: "cpu",
      quantity: 1,
      rawText: "AMD Ryzen 7 9700X",
      brand: "AMD",
      model: "Ryzen 7 9700X",
      specs: {},
      offers: [],
      priceCents: null,
      bundleId: null,
    };
    const wrong = offer(
      "Intel Core i9-14900K",
      100000,
      { socket: "LGA1700" },
      "Intel Core i9-14900K：LGA1700 插槽，售价 1000 元",
    );
    const right = offer(
      "AMD Ryzen 7 9700X",
      160000,
      { socket: "AM5" },
      "AMD Ryzen 7 9700X：AM5 插槽，售价 1600 元",
    );

    const wrongOnly = auditStatelessBuild(
      { build: { items: [{ ...base, offers: [wrong] }] } },
      OPTIONS,
    );
    expect(wrongOnly.data.items[0]).toMatchObject({
      priceCents: null,
      specs: {},
    });
    expect(wrongOnly.evidence.unverified).toEqual([
      expect.objectContaining({
        field: "model",
        value: "Intel Core i9-14900K",
        reason: expect.stringContaining("不一致"),
      }),
    ]);

    const mixed = auditStatelessBuild(
      { build: { items: [{ ...base, offers: [wrong, right] }] } },
      OPTIONS,
    );
    expect(mixed.data.items[0]).toMatchObject({
      priceCents: 160000,
      specs: { socket: "AM5" },
    });
    expect(mixed.evidence.unverified).toEqual([
      expect.objectContaining({
        field: "model",
        value: "Intel Core i9-14900K",
      }),
    ]);

    const explicit = auditStatelessBuild(
      {
        build: {
          items: [{ ...base, offers: [wrong], priceCents: 100000 }],
        },
      },
      OPTIONS,
    );
    expect(explicit.data.items[0]).toMatchObject({
      priceCents: 100000,
      priceBasis: "explicit",
      specs: {},
    });
    expect(explicit.evidence.unverified).toEqual([
      expect.objectContaining({ field: "model" }),
      expect.objectContaining({
        field: "priceCents",
        reason: expect.stringContaining("型号一致"),
      }),
    ]);
  });

  it("外围品类 specs 接受合法原始类型，不被八大件白名单误拒", () => {
    const output = auditStatelessBuild(
      {
        build: {
          items: [
            {
              category: "monitor",
              rawText: "27 英寸 IPS 显示器",
              specs: { panel: "IPS", sizeInch: 27, hasHdr: true },
              offers: [],
            },
          ],
        },
      },
      OPTIONS,
    );

    expect(output.inputErrors).toEqual([]);
    expect(output.data.items[0]?.specs).toEqual({
      panel: "IPS",
      sizeInch: 27,
      hasHdr: true,
    });
  });

  it("同一 bundleId 只计一次整包价，价格不一致或孤立成员被拒", () => {
    const bundled = auditStatelessBuild(
      {
        build: {
          items: [
            {
              category: "cpu",
              rawText: "CPU 主板套装",
              priceCents: 400000,
              bundleId: "combo",
              offers: [],
            },
            {
              category: "motherboard",
              rawText: "套装主板",
              priceCents: 400000,
              bundleId: "combo",
              offers: [],
            },
          ],
        },
      },
      OPTIONS,
    );
    expect(bundled.ok).toBe(true);
    expect(bundled.data.price.knownTotalCents).toBe(400000);
    expect(bundled.data.price.bundleIds).toEqual(["combo"]);

    const mismatch = auditStatelessBuild(
      {
        build: {
          items: [
            {
              category: "cpu",
              rawText: "CPU",
              priceCents: 400000,
              bundleId: "combo",
              offers: [],
            },
            {
              category: "motherboard",
              rawText: "主板",
              priceCents: 390000,
              bundleId: "combo",
              offers: [],
            },
          ],
        },
      },
      OPTIONS,
    );
    expect(mismatch.status).toBe("invalid");
    expect(mismatch.inputErrors).toEqual([
      expect.objectContaining({
        path: "build.items[0].bundleId",
        code: "bundle",
      }),
    ]);

    const orphan = auditStatelessBuild(
      {
        build: {
          items: [
            {
              category: "cpu",
              rawText: "CPU",
              priceCents: 150000,
              bundleId: "solo",
              offers: [],
            },
          ],
        },
      },
      OPTIONS,
    );
    expect(orphan.status).toBe("invalid");
    expect(orphan.inputErrors[0]).toMatchObject({
      path: "build.items[0].bundleId",
      code: "bundle",
    });
  });

  it("多报价不擅自挑价，显式 priceCents 才采用", () => {
    const offers = [
      offer("Ryzen 7 9700X", 150000, {}, "售价 1500 元"),
      offer("Ryzen 7 9700X", 140000, {}, "售价 1400 元"),
    ];
    const base: StatelessBuildItem = {
      category: "cpu",
      quantity: 1,
      rawText: "AMD Ryzen 7 9700X",
      brand: "AMD",
      model: "Ryzen 7 9700X",
      specs: {},
      offers,
      priceCents: null,
      bundleId: null,
    };

    const ambiguous = auditStatelessBuild(
      { build: { items: [base] } },
      OPTIONS,
    );
    expect(ambiguous.gaps.some((gap) => gap.kind === "ambiguousPrice")).toBe(true);
    expect(ambiguous.data.items[0]?.priceCents).toBeNull();
    expect(ambiguous.data.price.totalIsComplete).toBe(false);

    const explicit = auditStatelessBuild(
      { build: { items: [{ ...base, priceCents: 140000 }] } },
      OPTIONS,
    );
    expect(explicit.data.items[0]?.priceCents).toBe(140000);
    expect(explicit.data.items[0]?.priceBasis).toBe("explicit");
    expect(explicit.gaps.some((gap) => gap.kind === "ambiguousPrice")).toBe(false);
  });
});

describe("V3 无状态比较 zhuangji_compare", () => {
  it("A/B 规格观察严格隔离，未知差异保持 unknown 而不是平手", () => {
    const cpuA = goodItems()[0]!;
    const cpuB: StatelessBuildItem = {
      ...cpuA,
      rawText: "B 配置 CPU",
      specs: {},
      offers: [offer("Ryzen 7 9700X", 150000, {}, "售价 1500 元")],
    };
    const buildA: StatelessBuild = { id: "A", items: [cpuA] };
    const buildB: StatelessBuild = { id: "B", items: [cpuB] };

    const output = compareStatelessBuilds(
      { buildA, buildB, requirement: REQUIREMENT },
      OPTIONS,
    );

    expect(output.ok).toBe(true);
    expect(output.data.itemsA[0]?.specs).toMatchObject({
      socket: "AM5",
      cores: 8,
    });
    expect(output.data.itemsB[0]?.specs).toEqual({});
    const diff = output.data.comparison.diffs.find((entry) => entry.category === "cpu");
    expect(diff?.favors).toBe("unknown");
    expect(output.data.auditA.gaps).toHaveLength(23);
    expect(output.data.auditB.gaps).toHaveLength(27);
    expect(
      output.data.auditB.gaps.some((gap) => gap.description.includes("CPU")),
    ).toBe(true);
    expect(output.data.auditA.unverified).toEqual([]);
    expect(output.gaps.some((gap) => gap.side === "B")).toBe(true);
  });

  it("仅调用方显式价格且无来源观察时，明确标注总价不可直接比较", () => {
    const bare = (id: string): StatelessBuild => ({
      id,
      items: [
        {
          category: "cpu",
          quantity: 1,
          rawText: `${id} CPU`,
          brand: "AMD",
          model: "Ryzen 7 9700X",
          specs: {},
          offers: [],
          priceCents: 150000,
          bundleId: null,
        },
      ],
    });

    const output = compareStatelessBuilds(
      { buildA: bare("A"), buildB: bare("B") },
      OPTIONS,
    );

    expect(output.data.comparison.normalization.adjustments).toEqual(
      expect.arrayContaining([
        expect.stringContaining("缺少调用方来源引用"),
        expect.stringContaining("价格来源未完整核实"),
      ]),
    );
    expect(
      output.conclusion.keyPoints.some(
        (line) => line.includes("价格不可比") || line.includes("不可直接比较"),
      ),
    ).toBe(true);
    expect(output.data.auditA.unverified.some((entry) => entry.field === "priceCents")).toBe(true);
    expect(output.data.auditB.unverified.some((entry) => entry.field === "priceCents")).toBe(true);
  });

  it("非法 Requirement 字段使比较返回 invalid 并保留精确路径", () => {
    const output = compareStatelessBuilds(
      {
        buildA: { id: "A", items: goodItems() },
        buildB: { id: "B", items: goodItems() },
        requirement: { ...REQUIREMENT, targetResolution: "8K" },
      },
      OPTIONS,
    );

    expect(output.ok).toBe(false);
    expect(output.status).toBe("invalid");
    expect(output.inputErrors).toEqual([
      {
        path: "requirement.targetResolution",
        code: "enum",
        message: expect.any(String),
      },
    ]);
  });

  it("同平台多件商品不因 URL 不同被误报为价格渠道不一致", () => {
    const output = compareStatelessBuilds(
      {
        buildA: { id: "A", items: goodItems() },
        buildB: { id: "B", items: goodItems() },
        requirement: REQUIREMENT,
      },
      OPTIONS,
    );

    expect(
      output.data.comparison.normalization.adjustments.filter((line) =>
        line.includes("价格渠道不一致"),
      ),
    ).toEqual([]);
  });

  it("包含范围不同时判为不可直接比较整机", () => {
    const cpu = goodItems()[0]!;
    const monitor: StatelessBuildItem = {
      category: "monitor",
      quantity: 1,
      rawText: "27 寸显示器",
      brand: "AOC",
      model: "27G",
      specs: {},
      offers: [],
      priceCents: 100000,
      bundleId: null,
    };

    const output = compareStatelessBuilds(
      {
        buildA: { id: "A", items: [cpu, monitor] },
        buildB: { id: "B", items: [cpu] },
      },
      OPTIONS,
    );

    expect(output.data.comparison.normalization.comparable).toBe(false);
    expect(output.data.comparison.normalization.blockedBy).toHaveLength(1);
    expect(output.conclusion.verdict).toContain("包含范围不一致");
  });
});

describe("V3 无状态生成 zhuangji_build", () => {
  it("缺需求或缺候选时返回 needInput 与问题清单", () => {
    const output = buildStatelessRoutes({}, OPTIONS);

    expect(output.ok).toBe(true);
    expect(output.status).toBe("needInput");
    expect(output.data.routes).toEqual([]);
    expect(output.data.questions).toHaveLength(1);
    expect(output.gaps.some((gap) => gap.kind === "insufficientEvidence")).toBe(true);
  });

  it("候选数组校验使用 candidates[n] 精确路径", () => {
    const output = buildStatelessRoutes(
      {
        requirement: REQUIREMENT,
        candidates: [
          {
            category: "cpu",
            rawText: "",
            priceCents: -5,
            badField: "nope",
          },
        ],
      },
      OPTIONS,
    );

    expect(output.status).toBe("invalid");
    const paths = output.inputErrors.map((entry) => entry.path);
    expect(paths).toContain("candidates[0].priceCents");
    expect(paths).toContain("candidates[0].badField");
    expect(paths).toContain("candidates[0].rawText");
    expect(paths).not.toContain("candidates.items[0].priceCents");
  });

  it("从完整候选中确定性生成路线，并保留来源状态和合并规格", () => {
    const first = buildStatelessRoutes(
      { requirement: REQUIREMENT, candidates: goodItems() },
      OPTIONS,
    );
    const second = buildStatelessRoutes(
      { requirement: REQUIREMENT, candidates: goodItems() },
      OPTIONS,
    );

    expect(first.ok).toBe(true);
    expect(first.status).toBe("ok");
    expect(first.data.routes).toHaveLength(1);
    const route = first.data.routes[0]!;
    expect(route.totalCents).toBe(770000);
    expect(route.items).toHaveLength(8);
    expect(route.budgetStatus).toBe("within");
    expect(route.items.find((entry) => entry.category === "cpu")?.specs).toMatchObject({
      socket: "AM5",
      cores: 8,
      threads: 16,
    });
    expect(route.items.every((entry) => entry.priceSourceStatus === "complete")).toBe(true);
    expect(route.unverified).toEqual([]);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("build 从多报价中确定性选择最低未排除报价", () => {
    const items = goodItems();
    const cpuItem = items[0]!;
    items[0] = {
      ...cpuItem,
      offers: [
        cpuItem.offers[0]!,
        offer(
          "Ryzen 7 9700X",
          140000,
          cpuItem.offers[0]!.specs,
          "AMD Ryzen 7 9700X：AM5 插槽，8 核 16 线程，TDP 120W，支持 DDR5，内置核显 Zen5，售价 1400 元",
        ),
      ],
    };

    const output = buildStatelessRoutes(
      { requirement: REQUIREMENT, candidates: items },
      OPTIONS,
    );

    expect(output.status).toBe("ok");
    const route = output.data.routes[0]!;
    const cpu = route.items.find((entry) => entry.category === "cpu")!;
    expect(cpu.priceCents).toBe(140000);
    expect(cpu.selectedOffer?.priceCents).toBe(140000);
    expect(route.totalCents).toBe(760000);
  });

  it("E2E-02：京东/淘宝/拼多多同场比价，跳过缺货与不同 SKU，并列和缺源行为确定可见", () => {
    const requirement: Requirement = { ...REQUIREMENT, budgetCents: 1200000 };
    const items = goodItems();
    const cpu = items[0]!;
    const cpuSpecs = cpu.offers[0]!.specs;
    const cpuModel = "Ryzen 7 9700X 盒装（8核16线程）";
    const platformOffer = (
      platform: string,
      priceCents: number,
      priceYuan: string,
      url: string,
      store: string,
      overrides: Partial<ObservedOffer> = {},
    ): ObservedOffer =>
      offer(
        cpuModel,
        priceCents,
        cpuSpecs,
        `${platform} AMD ${cpuModel}：8 核 16 线程，AM5，售价 ${priceYuan} 元`,
        { platform, url, store, ...overrides },
      );

    const jd = platformOffer(
      "京东",
      287900,
      "2879",
      "https://item.jd.com/100147630258.html",
      "AMD京东自营旗舰店",
    );
    const taobao = platformOffer(
      "淘宝",
      289900,
      "2899",
      "https://item.taobao.com/item.htm?id=822584706246",
      "AMD官方店",
    );
    const pdd = platformOffer(
      "拼多多",
      253900,
      "2539",
      "https://mobile.yangkeduo.com/goods.html?goods_id=1044784810408",
      "大鹏拾店",
    );
    const pddOutOfStock = platformOffer(
      "拼多多",
      239900,
      "2399",
      "https://mobile.yangkeduo.com/goods.html?goods_id=out-of-stock",
      "缺货店",
      { stock: "outOfStock" },
    );
    const pddOem = offer(
      "Ryzen 7 9700X 散片",
      199900,
      cpuSpecs,
      "拼多多 AMD 锐龙7 9700X 散片：售价 1999 元",
      {
        platform: "拼多多",
        url: "https://mobile.yangkeduo.com/goods.html?goods_id=oem",
        store: "散片店",
      },
    );

    items[0] = {
      ...cpu,
      model: cpuModel,
      offers: [jd, taobao, pdd, pddOutOfStock, pddOem],
    };

    const output = buildStatelessRoutes(
      { requirement, candidates: items },
      OPTIONS,
    );
    expect(output.status).toBe("ok");
    const cpuSelected = output.data.routes[0]!.items.find(
      (entry) => entry.category === "cpu",
    )!;
    expect(cpuSelected.priceCents).toBe(253900);
    expect(cpuSelected.selectedOffer).toMatchObject({
      platform: "拼多多",
      store: "大鹏拾店",
      priceCents: 253900,
      stock: "inStock",
    });
    expect(output.data.routes[0]!.totalCents).toBe(873900);
    expect(
      output.evidence.unverified.some(
        (entry) =>
          entry.category === "cpu" &&
          entry.field === "model" &&
          entry.value === "Ryzen 7 9700X 散片" &&
          entry.reason.includes("报价观察型号") &&
          entry.reason.includes("不一致") &&
          entry.reason.includes("未采用该报价"),
      ),
    ).toBe(true);

    const tiedCpu = {
      ...items[0]!,
      offers: [
        platformOffer(
          "淘宝",
          253900,
          "2539",
          "https://item.taobao.com/item.htm?id=822584706246",
          "AMD官方店",
        ),
        platformOffer(
          "京东",
          253900,
          "2539",
          "https://item.jd.com/100147630258.html",
          "AMD京东自营旗舰店",
        ),
      ],
    };
    const gpu = items[1]!;
    items[0] = tiedCpu;
    items[1] = {
      ...gpu,
      offers: [{ ...gpu.offers[0]!, url: null }],
    };

    const tied = buildStatelessRoutes(
      { requirement, candidates: items },
      OPTIONS,
    );
    const tiedCpuSelected = tied.data.routes[0]!.items.find(
      (entry) => entry.category === "cpu",
    )!;
    expect(tiedCpuSelected.priceCents).toBe(253900);
    expect(tiedCpuSelected.selectedOffer?.platform).toBe("京东");
    const tiedGpuSelected = tied.data.routes[0]!.items.find(
      (entry) => entry.category === "gpu",
    )!;
    expect(tiedGpuSelected.priceSourceStatus).toBe("incomplete");
    expect(
      tied.evidence.unverified.some(
        (entry) =>
          entry.category === "gpu" &&
          entry.field === "priceCents" &&
          entry.reason.includes("缺少 URL"),
      ),
    ).toBe(true);
  });

  it("未提供 ObservedOffer 的显式价格保留 callerOnly 与 unverified", () => {
    const items = goodItems().map((entry) => ({
      ...entry,
      offers: [],
      specs: entry.offers[0]!.specs,
      priceCents: entry.offers[0]!.priceCents,
    }));

    const output = buildStatelessRoutes(
      { requirement: REQUIREMENT, candidates: items },
      OPTIONS,
    );

    expect(output.status).toBe("ok");
    const route = output.data.routes[0]!;
    expect(route.items.every((entry) => entry.priceSourceStatus === "callerOnly")).toBe(true);
    expect(route.items.every((entry) => entry.selectedOffer === null)).toBe(true);
    expect(output.evidence.unverified.some((entry) => entry.field === "priceCents")).toBe(true);
  });

  it("同一 bundleId 的套装价格只计一次，并保持成员完整", () => {
    const items = goodItems();
    const cpuSpecs = items[0]!.offers[0]!.specs;
    const mbSpecs = items[2]!.offers[0]!.specs;
    items[0] = {
      ...items[0]!,
      bundleId: "combo",
      priceCents: null,
      offers: [
        offer(
          "Ryzen 7 9700X",
          400000,
          cpuSpecs,
          "CPU 主板套装售价 4000 元；AMD Ryzen 7 9700X：AM5 插槽，8 核 16 线程，TDP 120W，支持 DDR5，内置核显 Zen5",
        ),
      ],
    };
    items[2] = {
      ...items[2]!,
      bundleId: "combo",
      priceCents: null,
      offers: [
        offer(
          "B650M",
          400000,
          mbSpecs,
          "CPU 主板套装售价 4000 元；ASUS B650M：AM5 插槽，B650 芯片组，MATX 板型，DDR5 内存，4 个内存插槽，2 个 M.2 插槽，支持 USB-C",
        ),
      ],
    };

    const output = buildStatelessRoutes(
      {
        requirement: { ...REQUIREMENT, budgetCents: 1000000 },
        candidates: items,
      },
      OPTIONS,
    );

    expect(output.status).toBe("ok");
    const route = output.data.routes[0]!;
    expect(route.totalCents).toBe(950000);
    expect(route.price.bundleIds).toEqual(["combo"]);
    expect(route.items.filter((entry) => entry.bundleId === "combo")).toHaveLength(2);
  });

  it("非核心品类候选被明确拒绝并列出原因，不静默丢弃", () => {
    const items = goodItems();
    items.push({
      category: "monitor",
      quantity: 1,
      rawText: "27 寸显示器",
      brand: "AOC",
      model: "27G",
      specs: {},
      offers: [],
      priceCents: 100000,
      bundleId: null,
    });

    const output = buildStatelessRoutes(
      { requirement: REQUIREMENT, candidates: items },
      OPTIONS,
    );

    expect(output.status).toBe("ok");
    expect(
      output.data.rejectedCandidates.some(
        (entry) =>
          entry.category === "monitor" &&
          entry.reason.includes("八大件"),
      ),
    ).toBe(true);
    expect(output.gaps.some((gap) => gap.kind === "invalidCandidate")).toBe(true);
  });
});
