/**
 * 派生规则 R15–R16：板型匹配与显示输出（20 号文档 §4.6 / §4.7）。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, itemsOfCategory, partOf, pick } from "../engine.ts";

const UPDATED_AT = "2026-10-09T00:00:00+08:00";

/** R15 · H · 主板板型必须在机箱支持列表内 */
export const mbCaseFormfactor: DerivedRule = {
  id: "mb.case.formfactor",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["mb.formFactor", "case.supportedFormFactors"],
  evaluate: (build, parts) => {
    const mb = partOf(parts, "motherboard");
    const c = partOf(parts, "case");
    if (!mb || !c) return null;
    if (mb.specs.kind !== "motherboard" || c.specs.kind !== "case") return null;
    const ff = pick(mb.specs.formFactor);
    const supported = pick(c.specs.supportedFormFactors);
    if (ff === null || supported === null || supported.includes(ff)) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, mb), indexOfPart(build, c)],
      vars: { a: ff, b: supported.join("、") },
    };
  },
  message: "主板板型 {a} 不在机箱支持列表（{b}）内，装不下",
  advice: "更换板型匹配的机箱或主板（大主板装不进小机箱；小主板可以装进大机箱）。",
  updatedAt: UPDATED_AT,
};

/**
 * R16 · H · 无核显 CPU 且配置单中无独显 → 整机没有任何显示输出。
 * 「无独显」= 配置单里没有 category 为 gpu 的条目（未匹配型号的显卡条目也算
 * 「声称有独显」，其型号缺口由 unmatchedPart / mustClarify 单独追责）。
 */
export const gpuRequiredNoIgpu: DerivedRule = {
  id: "gpu.required-no-igpu",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cpu.hasIgpu"],
  evaluate: (build, parts) => {
    const cpu = partOf(parts, "cpu");
    if (!cpu || cpu.specs.kind !== "cpu") return null;
    const hasIgpu = pick(cpu.specs.hasIgpu);
    if (hasIgpu !== false) return null;
    if (itemsOfCategory(build, "gpu").length > 0) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, cpu)],
    };
  },
  message: "该 CPU 没有核显，且配置单里没有独立显卡，整机没有任何显示输出（点得亮但没画面）",
  advice: "加一块独立显卡，或换用带核显的 CPU。",
  updatedAt: UPDATED_AT,
};

export const formfactorRules: DerivedRule[] = [mbCaseFormfactor, gpuRequiredNoIgpu];
