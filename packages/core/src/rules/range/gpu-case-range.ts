/**
 * R17 · S · 显卡长度（**档位区间**判定）。
 *
 * 适用场景：用户只写了「RTX 5080」，没给具体型号 → 型号库里的 `lengthMm` 拿不到，
 * 精确规则 R7 无法判定。此时用 L0 档位表给出**风险级**结论，而不是"请提供型号"。
 *
 * 🚨 它不是 R7 的替代品，而是**降级路径**：
 *  - GPU 已有确切 `lengthMm` → 本规则不适用（交给 R7 出 H 级结论）；
 *  - 没有档位数据 / 没有机箱限长 → 返回 null（交 CoverageGap 记账，不猜）。
 *
 * 结论一律 `basis: "estimated"`，报告里必须能看出"这是按区间估计的"。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, partOf, pick } from "../engine.ts";
import { gpuTierOf } from "./tier-table.ts";

const UPDATED_AT = "2026-10-19T00:00:00+08:00";

export const gpuCaseLengthRange: DerivedRule = {
  id: "gpu.case.length-range",
  category: "S",
  severity: "warning",
  kind: "derived",
  // 只依赖机箱限长；GPU 侧的 chipset/lengthMm 在 evaluate 里判（缺了要能安静降级）
  requires: ["case.maxGpuLengthMm"],
  appliesWhen: (parts) => {
    const gpu = partOf(parts, "gpu");
    if (!gpu || gpu.specs.kind !== "gpu") return false;
    // 有确切长度 → 精确规则 R7 负责；这里不重复报
    return pick(gpu.specs.lengthMm) === null;
  },
  evaluate: (build, parts) => {
    const gpu = partOf(parts, "gpu");
    const c = partOf(parts, "case");
    if (!gpu || !c) return null;
    if (gpu.specs.kind !== "gpu" || c.specs.kind !== "case") return null;

    const chipset = pick(gpu.specs.chipset);
    if (chipset === null) return null;
    const tier = gpuTierOf(chipset);
    if (tier === null) return null;

    const limit = pick(c.specs.maxGpuLengthMm);
    if (limit === null) return null;

    // 连最短的常见非公版都能放下 → 无风险
    if (limit >= tier.lengthMm.max) return null;

    const verdict =
      limit < tier.lengthMm.min ? "即使最短的非公版也大概率装不下" : "部分型号可能装不下";

    return {
      subjectItemIndexes: [indexOfPart(build, gpu), indexOfPart(build, c)].filter((i) => i >= 0),
      vars: {
        a: tier.display,
        b: tier.lengthMm.min,
        c: tier.lengthMm.max,
        d: limit,
        verdict,
      },
      basis: "estimated",
    };
  },
  message: "按档位估计，{a} 的非公版长度常见 {b}–{c}mm，机箱限长 {d}mm —— {verdict}",
  advice:
    "这是按芯片档位估算的区间，不是该卡的确切尺寸。请确认显卡具体型号（或选择长度 ≤ {d}mm 的型号），再复核这一项。",
  updatedAt: UPDATED_AT,
};

export const rangeRules: DerivedRule[] = [gpuCaseLengthRange];
