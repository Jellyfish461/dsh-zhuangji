/**
 * **L0 档位表**（`docs/PROJECT.md` §7）：芯片档位 → 功耗/长度/显存的**区间**。
 *
 * 用途：用户只写了「RTX 5080」、没有具体型号时，仍能给出**风险级**结论，
 * 而不是"请提供型号"。
 *
 * 🚨 三条纪律：
 *  1. **只写区间，不写单点值**——单点值会变成伪精确（不同非公版差异很大）；
 *  2. 每行必须带 `source` 与 `updatedAt`，便于审计与过期复核；
 *  3. 由本表得出的结论一律 `basis: "estimated"`，**不得冒充 H 级确定结论**。
 *
 * 数据口径：厂商公版规格 + 主流非公版的常见范围（取 5%–95% 分位，不是极值）。
 * 它回答的是"大概率在什么范围"，不是"这张卡一定多长"。
 */

export interface GpuTier {
  /** 与 `ExtractedFields.chipsetNorm` 同形（小写、去空格，如 "rtx5080"） */
  chipset: string;
  /** 展示名（写进报告，用户能对上） */
  display: string;
  /** 非公版长度常见区间（mm） */
  lengthMm: { min: number; max: number };
  /** 整卡功耗常见区间（W） */
  tdpW: { min: number; max: number };
  /** 该档位存在的显存档位（GB） */
  vramOptions: number[];
  source: string;
  updatedAt: string;
}

const UPDATED_AT = "2026-10-19";
const SOURCE = "厂商公开规格 + 主流非公版常见范围（5%–95% 分位）";

export const GPU_TIERS: readonly GpuTier[] = [
  // —— NVIDIA RTX 50 ——
  {
    chipset: "rtx5090",
    display: "RTX 5090",
    lengthMm: { min: 304, max: 360 },
    tdpW: { min: 450, max: 600 },
    vramOptions: [32],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx5080",
    display: "RTX 5080",
    lengthMm: { min: 304, max: 360 },
    tdpW: { min: 320, max: 400 },
    vramOptions: [16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx5070ti",
    display: "RTX 5070 Ti",
    lengthMm: { min: 300, max: 360 },
    tdpW: { min: 280, max: 320 },
    vramOptions: [16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx5070",
    display: "RTX 5070",
    lengthMm: { min: 240, max: 336 },
    tdpW: { min: 220, max: 260 },
    vramOptions: [12],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx5060ti",
    display: "RTX 5060 Ti",
    lengthMm: { min: 240, max: 300 },
    tdpW: { min: 150, max: 180 },
    vramOptions: [8, 16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx5060",
    display: "RTX 5060",
    lengthMm: { min: 200, max: 280 },
    tdpW: { min: 120, max: 150 },
    vramOptions: [8],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  // —— NVIDIA RTX 40 ——
  {
    chipset: "rtx4090",
    display: "RTX 4090",
    lengthMm: { min: 304, max: 360 },
    tdpW: { min: 450, max: 600 },
    vramOptions: [24],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx4080",
    display: "RTX 4080",
    lengthMm: { min: 304, max: 340 },
    tdpW: { min: 320, max: 360 },
    vramOptions: [16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx4070ti",
    display: "RTX 4070 Ti",
    lengthMm: { min: 300, max: 340 },
    tdpW: { min: 280, max: 300 },
    vramOptions: [12, 16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx4070",
    display: "RTX 4070",
    lengthMm: { min: 240, max: 330 },
    tdpW: { min: 200, max: 220 },
    vramOptions: [12],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx4060ti",
    display: "RTX 4060 Ti",
    lengthMm: { min: 240, max: 300 },
    tdpW: { min: 150, max: 165 },
    vramOptions: [8, 16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rtx4060",
    display: "RTX 4060",
    lengthMm: { min: 200, max: 260 },
    tdpW: { min: 115, max: 130 },
    vramOptions: [8],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  // —— AMD RX 9000 / 7000 ——
  {
    chipset: "rx9070xt",
    display: "RX 9070 XT",
    lengthMm: { min: 267, max: 340 },
    tdpW: { min: 300, max: 330 },
    vramOptions: [16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rx9070",
    display: "RX 9070",
    lengthMm: { min: 267, max: 330 },
    tdpW: { min: 220, max: 260 },
    vramOptions: [16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rx7900xtx",
    display: "RX 7900 XTX",
    lengthMm: { min: 287, max: 360 },
    tdpW: { min: 350, max: 420 },
    vramOptions: [24],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rx7900xt",
    display: "RX 7900 XT",
    lengthMm: { min: 267, max: 345 },
    tdpW: { min: 300, max: 350 },
    vramOptions: [20],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rx7800xt",
    display: "RX 7800 XT",
    lengthMm: { min: 267, max: 330 },
    tdpW: { min: 263, max: 280 },
    vramOptions: [16],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rx7700xt",
    display: "RX 7700 XT",
    lengthMm: { min: 240, max: 320 },
    tdpW: { min: 245, max: 260 },
    vramOptions: [12],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "rx7600",
    display: "RX 7600",
    lengthMm: { min: 200, max: 280 },
    tdpW: { min: 165, max: 180 },
    vramOptions: [8],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  // —— Intel Arc ——
  {
    chipset: "arcb580",
    display: "Arc B580",
    lengthMm: { min: 240, max: 280 },
    tdpW: { min: 190, max: 220 },
    vramOptions: [12],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
  {
    chipset: "arca750",
    display: "Arc A750",
    lengthMm: { min: 240, max: 300 },
    tdpW: { min: 225, max: 250 },
    vramOptions: [8],
    source: SOURCE,
    updatedAt: UPDATED_AT,
  },
];

/** 按归一化芯片键查档位（精确匹配；查不到 → null，由调用方如实降级） */
export function gpuTierOf(chipset: string): GpuTier | null {
  const key = chipset.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return GPU_TIERS.find((t) => t.chipset === key) ?? null;
}
