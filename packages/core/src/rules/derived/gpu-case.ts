/**
 * 派生规则 R7：显卡 ↔ 机箱（20 号文档 §4.3）。
 *
 * 原 R8「gpu.case.slots」已删除（T-0.1）：CaseSpecs 没有挡板位字段，
 * 它的 evaluate 恒返回 null，唯一作用是产出一条补救建议为假的 gap。
 * 等契约补上机箱挡板位字段后再实现厚度比较。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, partOf, pick } from "../engine.ts";

const UPDATED_AT = "2026-10-09T00:00:00+08:00";

/** R7 · H · 显卡长度不得超过机箱显卡限长 */
export const gpuCaseLength: DerivedRule = {
  id: "gpu.case.length",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["gpu.lengthMm", "case.maxGpuLengthMm"],
  evaluate: (build, parts) => {
    const gpu = partOf(parts, "gpu");
    const c = partOf(parts, "case");
    if (!gpu || !c) return null;
    if (gpu.specs.kind !== "gpu" || c.specs.kind !== "case") return null;
    const len = pick(gpu.specs.lengthMm);
    const max = pick(c.specs.maxGpuLengthMm);
    if (len === null || max === null || len <= max) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, gpu), indexOfPart(build, c)],
      vars: { a: len, b: max },
    };
  },
  message: "显卡长度 {a}mm 超过机箱显卡限长 {b}mm，装不进去",
  advice: "更换更短的显卡，或更换显卡限长更大的机箱（部分机箱拆硬盘架可腾出空间，但需实测确认）。",
  updatedAt: UPDATED_AT,
};

export const gpuCaseRules: DerivedRule[] = [gpuCaseLength];
