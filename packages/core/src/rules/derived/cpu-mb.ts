/**
 * 派生规则 R1–R2：CPU ↔ 主板（20 号文档 §4.1）。
 * 全部是纯字段比较，不需要硬件知识；依赖字段缺失 → 返回 null + CoverageGap（由 report/gaps.ts 记账）。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, partOf, pick } from "../engine.ts";

const UPDATED_AT = "2026-10-09T00:00:00+08:00";

/** R1 · H · CPU 插槽必须与主板插槽一致（不一致 = 物理装不上） */
export const socketMatch: DerivedRule = {
  id: "cpu.mb.socket-match",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cpu.socket", "mb.socket"],
  evaluate: (build, parts) => {
    const cpu = partOf(parts, "cpu");
    const mb = partOf(parts, "motherboard");
    if (!cpu || !mb) return null;
    if (cpu.specs.kind !== "cpu" || mb.specs.kind !== "motherboard") return null;
    const a = pick(cpu.specs.socket);
    const b = pick(mb.specs.socket);
    if (a === null || b === null || a === b) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, cpu), indexOfPart(build, mb)],
      vars: { a, b },
    };
  },
  message: "CPU 插槽是 {a}，主板插槽是 {b}，物理上装不上",
  advice: "CPU 与主板的插槽必须完全一致，请更换插槽一致的主板或 CPU。",
  updatedAt: UPDATED_AT,
};

/** R2 · H · 主板内存类型必须被 CPU 支持 */
export const memoryTypeSupported: DerivedRule = {
  id: "cpu.mb.memory-type-supported",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cpu.memoryTypes", "mb.memoryType"],
  evaluate: (build, parts) => {
    const cpu = partOf(parts, "cpu");
    const mb = partOf(parts, "motherboard");
    if (!cpu || !mb) return null;
    if (cpu.specs.kind !== "cpu" || mb.specs.kind !== "motherboard") return null;
    const cpuTypes = pick(cpu.specs.memoryTypes);
    const mbType = pick(mb.specs.memoryType);
    if (cpuTypes === null || mbType === null) return null;
    if (cpuTypes.includes(mbType)) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, mb), indexOfPart(build, cpu)],
      vars: { a: mbType, b: cpuTypes.join("、") },
    };
  },
  message: "主板内存类型 {a} 不被该 CPU 支持（CPU 仅支持 {b}）",
  advice: "请更换 CPU 或主板，使两者支持的内存类型一致。",
  updatedAt: UPDATED_AT,
};

export const cpuMbRules: DerivedRule[] = [socketMatch, memoryTypeSupported];
