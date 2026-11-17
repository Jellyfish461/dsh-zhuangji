/**
 * T-2.1：matchByTitle 三层匹配。
 * 重点：① 真实标题能命中 ② **不同 variantKey 绝不混为一谈**（显存/容量/功率/频率冲突必须拒绝）
 *      ③ 低置信度时 partId: null 而不是猜。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import type { Catalog } from "../src/model/index.ts";
import { loadCatalog, matchByTitle } from "../src/catalog/index.ts";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url))); // packages/core
let catalog: Catalog;

beforeAll(async () => {
  catalog = await loadCatalog(path.join(ROOT, "..", "..", "fixtures", "catalog"));
});

describe("真实标题命中（fixture 型号库）", () => {
  it("显卡：影驰 RTX 5070 Ti 魔刃 OC 16GB", () => {
    const m = matchByTitle(catalog, "影驰GeForce RTX 5070 Ti 魔刃 OC 16GB 显卡");
    expect(m.partId).toBe("part-gpu-galax-5070ti-moren-oc-16g");
    expect(m.variantKey).toBe("gpu:galax:5070ti-moren-oc:16g");
    expect(["exact", "high"]).toContain(m.confidence);
  });

  it("CPU：AMD Ryzen 7 9800X3D 盒装", () => {
    const m = matchByTitle(catalog, "AMD 锐龙7 9800X3D 盒装 处理器");
    expect(m.partId).toBe("part-cpu-amd-9800x3d");
    expect(["exact", "high"]).toContain(m.confidence);
  });

  it("内存：十铨 XTREEM DDR5 8200 48GB（2×24GB）", () => {
    const m = matchByTitle(catalog, "十铨科技XTREEM幻镜 DDR5 8200 48GB（2×24GB）内存条");
    expect(m.partId).toBe("part-memory-teamgroup-xtreem-ddr5-8200-48g");
  });

  it("存储：致态 TiPro9000 2TB", () => {
    const m = matchByTitle(catalog, "致态TiPro9000（2TB）固态硬盘 NVMe");
    expect(m.partId).toBe("part-storage-zhitai-tipro9000-2tb");
  });

  it("电源：海韵 FOCUS GX-850 850W 金牌全模组", () => {
    const m = matchByTitle(catalog, "海韵FOCUS GX-850 850W 金牌全模组电源");
    expect(m.partId).toBe("part-psu-seasonic-focus-gx-850");
  });

  it("主板：微星 MPG X870E CARBON WIFI", () => {
    const m = matchByTitle(catalog, "微星MPG X870E CARBON WIFI 主板");
    expect(m.partId).toBe("part-motherboard-msi-x870e-carbon-wifi");
  });

  it("散热：海盗船 TITAN 360 水冷", () => {
    const m = matchByTitle(catalog, "美商海盗船TITAN 360 RX RGB 一体式水冷散热器");
    expect(m.partId).toBe("part-cooler-corsair-titan-360-rx-rgb");
  });
});

describe("🚨 SKU 不混淆（契约 §2.2）：规格冲突必须拒绝，绝不匹配到错型号", () => {
  it("显卡写 8GB 时不得匹配到库中的 16GB 版本", () => {
    const m = matchByTitle(catalog, "影驰 RTX 5070 Ti 魔刃 OC 8GB 显卡");
    expect(m.partId).not.toBe("part-gpu-galax-5070ti-moren-oc-16g");
    expect(m.variantKey).not.toBe("gpu:galax:5070ti-moren-oc:16g");
  });

  it("SSD 写 1TB 时不得匹配到 2TB 版本（容量即不同 SKU）", () => {
    const m = matchByTitle(catalog, "致态TiPro9000 1TB 固态硬盘");
    expect(m.partId).not.toBe("part-storage-zhitai-tipro9000-2tb");
  });

  it("电源写 750W 时不得匹配到 850W 版本", () => {
    const m = matchByTitle(catalog, "海韵FOCUS GX-750 750W 金牌电源");
    expect(m.partId).not.toBe("part-psu-seasonic-focus-gx-850");
  });

  it("内存写 DDR4 时不得匹配到 DDR5 版本", () => {
    const m = matchByTitle(catalog, "金士顿 FURY DDR4 3200 32GB 单条");
    expect(m.partId).toBe("part-memory-kingston-fury-ddr4-3200-32g-single");
  });

  it("跨品牌不得误配：写微星不得命中华硕", () => {
    const m = matchByTitle(catalog, "微星 GeForce RTX 5070 Ti 魔刃 OC 16GB");
    expect(m.partId).not.toBe("part-gpu-galax-5070ti-moren-oc-16g");
  });
});

describe("低置信度 / 无型号 → partId: null，不猜", () => {
  it("只写「金牌电源 750W」→ 无具体型号，partId 为 null", () => {
    const m = matchByTitle(catalog, "金牌电源 750W 全模组");
    expect(m.partId).toBeNull();
    expect(m.variantKey).toBeNull();
    expect(["none", "low"]).toContain(m.confidence);
  });

  it("完全无关的文本 → none + 候选为空", () => {
    const m = matchByTitle(catalog, "这是一段和硬件无关的文字");
    expect(m.partId).toBeNull();
    expect(m.confidence).toBe("none");
  });

  it("extracted 字段如实给出（供调试与人工核对）", () => {
    const m = matchByTitle(catalog, "影驰 RTX 5070 Ti 魔刃 OC 16GB");
    expect(m.extracted.brandKey).toBe("galax");
    expect(m.extracted.vramGb).toBe(16);
    expect(m.extracted.category).toBe("gpu");
  });
});

describe("② LLM 抽取钩子（只抽字段，判定仍走确定性层）", () => {
  it("钩子补出 category 后能命中（core 本身不含任何 LLM 依赖）", () => {
    const m = matchByTitle(catalog, "海韵 GX850 金牌", {
      llmExtract: () => ({ category: "psu", brandKey: "seasonic", wattageW: 850 }),
    });
    expect(m.partId).toBe("part-psu-seasonic-focus-gx-850");
  });
});
