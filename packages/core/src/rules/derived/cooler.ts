/**
 * 派生规则 R9–R12：散热器（20 号文档 §4.4）。
 * R10/R11 按 cooler.type 分流（契约 v1.5 的 appliesWhen）：风冷查高度、水冷查冷排 ——
 * 类型明确不匹配的一方不参与求值、也不记缺口（不适用 ≠ 数据缺失）。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, partOf, pick } from "../engine.ts";

const UPDATED_AT = "2026-10-09T00:00:00+08:00";

/** R9 · H · 散热器扣具必须支持 CPU 插槽 */
export const socketSupported: DerivedRule = {
  id: "cooler.socket-supported",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cpu.socket", "cooler.supportedSockets"],
  evaluate: (build, parts) => {
    const cpu = partOf(parts, "cpu");
    const cooler = partOf(parts, "cooler");
    if (!cpu || !cooler) return null;
    if (cpu.specs.kind !== "cpu" || cooler.specs.kind !== "cooler") return null;
    const sock = pick(cpu.specs.socket);
    const supported = pick(cooler.specs.supportedSockets);
    if (sock === null || supported === null || supported.includes(sock)) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, cooler), indexOfPart(build, cpu)],
      vars: { a: sock, b: supported.join("、") },
    };
  },
  message: "散热器扣具不支持 {a} 插槽（扣具支持列表：{b}），装不上",
  advice: "更换扣具兼容该插槽的散热器，或向散热器厂商购买对应的扣具包。",
  updatedAt: UPDATED_AT,
};

/** R10 · H · 风冷：散热器高度不得超过机箱散热器限高 */
export const coolerCaseHeight: DerivedRule = {
  id: "cooler.case-height",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cooler.type", "cooler.heightMm", "case.maxCoolerHeightMm"],
  /**
   * 适用性（T-0.2，契约 v1.5）：仅当散热器是风冷（或类型未知、或散热器缺件）
   * 时才适用——水冷没有「风冷高度」概念，heightMm 为 null 是不适用，不是数据缺失。
   * 类型未知/缺件时不能排除适用 → 返回 true，交由 requires 缺口记账（P5：不静默跳过）。
   */
  appliesWhen: (parts) => {
    const cooler = partOf(parts, "cooler");
    if (!cooler || cooler.specs.kind !== "cooler") return true;
    return pick(cooler.specs.type) !== "aio";
  },
  evaluate: (build, parts) => {
    const cooler = partOf(parts, "cooler");
    const c = partOf(parts, "case");
    if (!cooler || !c) return null;
    if (cooler.specs.kind !== "cooler" || c.specs.kind !== "case") return null;
    const type = pick(cooler.specs.type);
    if (type !== "air") return null; // 水冷不查高度（由 R11 查冷排）
    const h = pick(cooler.specs.heightMm);
    const max = pick(c.specs.maxCoolerHeightMm);
    if (h === null || max === null || h <= max) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, cooler), indexOfPart(build, c)],
      vars: { a: h, b: max },
    };
  },
  message: "风冷散热器高度 {a}mm 超过机箱散热器限高 {b}mm，侧板盖不上",
  advice: "更换更矮的风冷散热器（或改水冷），或更换散热限高更大的机箱。",
  updatedAt: UPDATED_AT,
};

/** R11 · H · 水冷：冷排规格必须在机箱支持的冷排列表内 */
export const coolerCaseRadiator: DerivedRule = {
  id: "cooler.case-radiator",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cooler.type", "cooler.radiatorSizeMm", "case.radiatorSupport"],
  /**
   * 适用性（T-0.2，契约 v1.5）：仅当散热器是水冷（或类型未知、或散热器缺件）
   * 时才适用——风冷没有冷排，radiatorSizeMm 为 null 是不适用，不是数据缺失。
   */
  appliesWhen: (parts) => {
    const cooler = partOf(parts, "cooler");
    if (!cooler || cooler.specs.kind !== "cooler") return true;
    return pick(cooler.specs.type) !== "air";
  },
  evaluate: (build, parts) => {
    const cooler = partOf(parts, "cooler");
    const c = partOf(parts, "case");
    if (!cooler || !c) return null;
    if (cooler.specs.kind !== "cooler" || c.specs.kind !== "case") return null;
    const type = pick(cooler.specs.type);
    if (type !== "aio") return null; // 风冷不查冷排（由 R10 查高度）
    const rad = pick(cooler.specs.radiatorSizeMm);
    const support = pick(c.specs.radiatorSupport);
    if (rad === null || support === null || support.includes(rad)) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, cooler), indexOfPart(build, c)],
      vars: { a: rad, b: support.join("、") },
    };
  },
  message: "{a}mm 冷排不在机箱支持的冷排规格内（机箱支持：{b}），装不下",
  advice: "更换支持该冷排尺寸的机箱，或改用机箱支持的冷排大小（或风冷）。",
  updatedAt: UPDATED_AT,
};

/**
 * R12 · S · 散热器解热能力应 ≥ CPU 功耗上限（pl2W 未知时退回标称 tdpW）
 *
 * 🚨 **不要用第三方评测数值去填 `cooler.tdpRatingW`**（决策 D2 = ②，2026-10-14）。
 *
 * 原因：评测给出的"解热能力"是**条件依赖量**——随室温、机箱风道、风扇转速、
 * 以及判据（"不降频"还是"不超 95°C"）变化，同一款散热器不同评测能差出几十瓦。
 * 拿它跟 `pl2W` 做确定性比较，**过不了 P3**：它的适用边界由「哪家评测 + 哪套条件」决定，
 * 不由任何规格字段决定。
 *
 * 实测现状：全库 `tdpRatingW` **1082/1082 为 null**、`cpu.pl2W` 仅 31/81 ——
 * 这条规则在真实库上恒不可判定。此时**不新增 S 级违规**，而是由
 * `report/gaps.ts` 的字段专属话术给出**可执行的核实指引**（T-0.7）。
 * 数值分支保留：将来若出现**可核实来源**（而非评测）再启用。
 */
export const tdpAdequate: DerivedRule = {
  id: "cooler.tdp-adequate",
  category: "S",
  severity: "warning",
  kind: "derived",
  requires: ["cpu.pl2W", "cpu.tdpW", "cooler.tdpRatingW"],
  evaluate: (build, parts) => {
    const cpu = partOf(parts, "cpu");
    const cooler = partOf(parts, "cooler");
    if (!cpu || !cooler) return null;
    if (cpu.specs.kind !== "cpu" || cooler.specs.kind !== "cooler") return null;
    const pl2 = pick(cpu.specs.pl2W);
    const tdp = pick(cpu.specs.tdpW);
    const rating = pick(cooler.specs.tdpRatingW);
    const limit = pl2 ?? tdp;
    if (limit === null || rating === null || rating >= limit) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, cooler), indexOfPart(build, cpu)],
      vars: { a: rating, b: limit },
    };
  },
  message: "散热器解热能力 {a}W 低于 CPU 持续功耗上限 {b}W，可能压不住导致降频",
  advice: "更换解热能力更强的散热器（高端风冷或更大冷排的水冷）。",
  updatedAt: UPDATED_AT,
};

export const coolerRules: DerivedRule[] = [
  socketSupported,
  coolerCaseHeight,
  coolerCaseRadiator,
  tdpAdequate,
];
