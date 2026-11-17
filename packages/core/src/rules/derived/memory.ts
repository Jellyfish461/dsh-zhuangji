/**
 * 派生规则 R3–R6：内存（20 号文档 §4.2）。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, itemsOfCategory, partOf, pick } from "../engine.ts";

const UPDATED_AT = "2026-10-09T00:00:00+08:00";

/** R3 · H · 内存代际必须与主板内存类型一致（DDR4/DDR5 插槽不同，插不上） */
export const typeMatchMb: DerivedRule = {
  id: "mem.type-match-mb",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["mem.memoryType", "mb.memoryType"],
  evaluate: (build, parts) => {
    const mem = partOf(parts, "memory");
    const mb = partOf(parts, "motherboard");
    if (!mem || !mb) return null;
    if (mem.specs.kind !== "memory" || mb.specs.kind !== "motherboard") return null;
    const a = pick(mem.specs.memoryType);
    const b = pick(mb.specs.memoryType);
    if (a === null || b === null || a === b) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, mem), indexOfPart(build, mb)],
      vars: { a, b },
    };
  },
  message: "内存是 {a}，主板只支持 {b}，内存插槽不同，插不上",
  advice: "DDR4 与 DDR5 的金手指缺口位置不同，物理不兼容，请更换内存或主板。",
  updatedAt: UPDATED_AT,
};

/** R4 · H · 内存条数（含多组内存与数量）不得超过主板插槽数 */
export const slotsSufficient: DerivedRule = {
  id: "mem.slots-sufficient",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["mem.kitCount", "mb.memorySlots"],
  evaluate: (build, parts) => {
    const memIdx = itemsOfCategory(build, "memory");
    if (memIdx.length === 0) return null;
    const mb = partOf(parts, "motherboard");
    if (!mb || mb.specs.kind !== "motherboard") return null;
    const slots = pick(mb.specs.memorySlots);
    if (slots === null) return null;

    let total = 0;
    for (const i of memIdx) {
      const p = parts.byItemIndex[i];
      if (!p || p.specs.kind !== "memory") return null;
      const kit = pick(p.specs.kitCount);
      const qty = pick(build.items[i]?.quantity);
      if (kit === null || qty === null || kit < 1 || qty < 1) return null;
      total += kit * qty;
    }
    if (total <= slots) return null;
    return {
      subjectItemIndexes: [...memIdx, indexOfPart(build, mb)],
      vars: { a: total, b: slots },
    };
  },
  message: "内存共 {a} 条，超过主板的 {b} 个内存插槽",
  advice: "减少内存条数，或更换插槽数更多的主板；多通道建议直接用同型号套装。",
  updatedAt: UPDATED_AT,
};

/** R5 · S · 单条 ≥16GB 内存运行在单通道，带宽减半 */
export const singleChannelWarning: DerivedRule = {
  id: "mem.single-channel-warning",
  category: "S",
  severity: "warning",
  kind: "derived",
  requires: ["mem.kitCount", "mem.totalCapacityGb"],
  evaluate: (build, parts) => {
    for (const i of itemsOfCategory(build, "memory")) {
      const p = parts.byItemIndex[i];
      if (!p || p.specs.kind !== "memory") continue;
      const kit = pick(p.specs.kitCount);
      const cap = pick(p.specs.totalCapacityGb);
      if (kit === null || cap === null) continue;
      if (kit === 1 && cap >= 16) {
        return { subjectItemIndexes: [i], vars: { a: cap } };
      }
    }
    return null;
  },
  message: "单条 {a}GB 内存是单通道，内存带宽减半，游戏帧数明显低于两条同容量",
  advice:
    "建议换成两条同容量、同型号的内存组成双通道（带宽翻倍）；预算受限时，双通道优先于单条大容量。",
  updatedAt: UPDATED_AT,
};

/** R6 · S · 混插不同型号（variantKey 不同）的内存有兼容风险 */
export const kitMismatch: DerivedRule = {
  id: "mem.kit-mismatch",
  category: "S",
  severity: "warning",
  kind: "derived",
  requires: ["mem.variantKey"],
  evaluate: (build, parts) => {
    const memIdx = itemsOfCategory(build, "memory");
    if (memIdx.length < 2) return null;

    const keys = new Set<string>();
    const names: string[] = [];
    for (const i of memIdx) {
      const p = parts.byItemIndex[i];
      // 有未匹配的内存项就无法核实是否混插 —— 不猜，返回 null（缺口由 unmatchedPart 记账）
      if (!p) return null;
      keys.add(p.variantKey);
      names.push(`${p.brand} ${p.model}`);
    }
    if (keys.size < 2) return null;
    return {
      subjectItemIndexes: memIdx,
      vars: { n: keys.size, list: names.join("、") },
    };
  },
  message: "配置单混用了 {n} 种不同型号的内存（{list}），混插有兼容风险（尤其高频下）",
  advice: "建议改用同一型号的套装内存；若必须混插，请向卖家确认已在同款主板上实测兼容。",
  updatedAt: UPDATED_AT,
};

export const memoryRules: DerivedRule[] = [
  typeMatchMb,
  slotsSufficient,
  singleChannelWarning,
  kitMismatch,
];
