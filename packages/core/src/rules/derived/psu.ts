/**
 * 派生规则 R13–R14：电源（20 号文档 §4.5）。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, partOf, pick } from "../engine.ts";
import { checkPciePower, parsePowerConnectors } from "./power-connectors.ts";

const UPDATED_AT = "2026-10-09T00:00:00+08:00";

/**
 * R13 · H · 电源功率充足性：psu.wattageW ≥ ceil((cpu.tdpW + gpu.tdpW) × 1.3)。
 * ×1.3 是余量系数；计算过程写进 advice，让用户看到「为什么」。
 * 无独显时按 CPU 单独估算（GPU 项计 0W，advice 中如实标注）。
 * 用整数分子 ceil((cpu+gpu)*13/10) 避免 0.1 的浮点进位歧义。
 */
export const wattageAdequate: DerivedRule = {
  id: "psu.wattage-adequate",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["cpu.tdpW", "gpu.tdpW", "psu.wattageW"],
  evaluate: (build, parts) => {
    const cpu = partOf(parts, "cpu");
    const psu = partOf(parts, "psu");
    if (!cpu || !psu) return null;
    if (cpu.specs.kind !== "cpu" || psu.specs.kind !== "psu") return null;

    const cpuW = pick(cpu.specs.tdpW);
    if (cpuW === null) return null;

    const gpu = partOf(parts, "gpu");
    let gpuW = 0;
    if (gpu) {
      if (gpu.specs.kind !== "gpu") return null;
      const g = pick(gpu.specs.tdpW);
      if (g === null) return null;
      gpuW = g;
    }

    const watt = pick(psu.specs.wattageW);
    if (watt === null) return null;

    const required = Math.ceil(((cpuW + gpuW) * 13) / 10);
    if (watt >= required) return null;
    return {
      subjectItemIndexes: [
        indexOfPart(build, psu),
        indexOfPart(build, cpu),
        indexOfPart(build, gpu),
      ],
      vars: { a: watt, b: required, cpu: cpuW, gpu: gpuW },
    };
  },
  message: "电源 {a}W 不足：这套配置至少需要 {b}W",
  advice:
    "计算过程：(CPU {cpu}W + GPU {gpu}W) × 1.3 余量系数 → 需要额定 ≥ {b}W。请更换更大功率的电源。",
  updatedAt: UPDATED_AT,
};

/**
 * R14 · H · 电源供电接口覆盖显卡需求（契约 v1.13 / D7）。
 *
 * `psu.connectors` 是全部输出口：20+4pin、4+4pin/EPS、SATA、Molex 不参与
 * 显卡 PCIe 计数；8pin 与 6+2pin 可向下兼容 6pin；12VHPWR / 12V-2x6 单独计数，
 * 没有原生接口时按随卡转接线需要 2 个 8pin。无法识别的接口不在这里判通过，
 * 由 S 级数据质量规则显式提示。
 */

export const connectorMatch: DerivedRule = {
  id: "psu.connector-match",
  category: "H",
  severity: "error",
  kind: "derived",
  requires: ["gpu.powerConnectors", "psu.connectors"],
  evaluate: (build, parts) => {
    const gpu = partOf(parts, "gpu");
    const psu = partOf(parts, "psu");
    if (!gpu || !psu) return null;
    if (gpu.specs.kind !== "gpu" || psu.specs.kind !== "psu") return null;

    const gpuConnectors = pick(gpu.specs.powerConnectors);
    const psuConnectors = pick(psu.specs.connectors);
    if (gpuConnectors === null || psuConnectors === null) return null;

    const verdict = checkPciePower(gpuConnectors, psuConnectors);
    if (verdict.status !== "insufficient") return null;
    return {
      subjectItemIndexes: [indexOfPart(build, psu), indexOfPart(build, gpu)],
      vars: {
        a: verdict.offer8pin,
        b: verdict.need8pin,
        c: verdict.offer12vhpwr,
        d: verdict.need12vhpwr,
        reason: verdict.reason ?? "电源 PCIe 供电不足",
      },
    };
  },
  message: "电源 PCIe 供电不足：需要 8pin {b} 个，电源只有 {a} 个（{reason}）",
  advice:
    "更换 PCIe 供电口更多的电源。12VHPWR / 12V-2x6 与 8pin 分开计数；没有原生 12VHPWR 时按随卡转接线需要 2 个 8pin。主板 20+4pin、CPU 4+4pin/EPS 与 SATA/Molex 不计入显卡供电。功率是否足够由 psu.wattage-adequate 单独判定。",
  updatedAt: UPDATED_AT,
};

/** S · 电源接口清单含无法识别的项：不能静默当作通过。 */
export const psuConnectorDataQuality: DerivedRule = {
  id: "psu.connector-data-quality",
  category: "S",
  severity: "warning",
  kind: "derived",
  requires: ["psu.connectors"],
  evaluate: (build, parts) => {
    const psu = partOf(parts, "psu");
    if (!psu || psu.specs.kind !== "psu") return null;
    const connectors = pick(psu.specs.connectors);
    if (connectors === null) return null;
    const unknown =
      connectors.length === 0 ? ["(空清单)"] : parsePowerConnectors(connectors).unknown;
    if (unknown.length === 0) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, psu)],
      vars: { unknown: unknown.join("、") },
    };
  },
  message: "电源接口清单含无法识别的项：{unknown}；这些接口没有参与显卡供电判定",
  advice:
    "请按电源铭牌或官网规格改写 connectors，例如 8pin、6+2pin、12VHPWR、12V-2x6、20+4pin、4+4pin、SATA、Molex。识别不了就不能确认供电是否够。",
  updatedAt: UPDATED_AT,
};

/** S · 显卡供电接口含无法识别的项：不能静默当作通过。 */
export const gpuConnectorDataQuality: DerivedRule = {
  id: "gpu.connector-data-quality",
  category: "S",
  severity: "warning",
  kind: "derived",
  requires: ["gpu.powerConnectors"],
  evaluate: (build, parts) => {
    const gpu = partOf(parts, "gpu");
    if (!gpu || gpu.specs.kind !== "gpu") return null;
    const connectors = pick(gpu.specs.powerConnectors);
    if (connectors === null) return null;
    const unknown =
      connectors.length === 0 ? ["(空清单)"] : parsePowerConnectors(connectors).unknown;
    if (unknown.length === 0) return null;
    return {
      subjectItemIndexes: [indexOfPart(build, gpu)],
      vars: { unknown: unknown.join("、") },
    };
  },
  message: "显卡供电接口含无法识别的项：{unknown}；电源兼容性没有完成判定",
  advice:
    "请按显卡官网规格改写 powerConnectors，例如 8pin、6+2pin、12VHPWR、12V-2x6。识别不了就不能确认电源是否插得满。",
  updatedAt: UPDATED_AT,
};

export const psuRules: DerivedRule[] = [
  wattageAdequate,
  connectorMatch,
  psuConnectorDataQuality,
  gpuConnectorDataQuality,
];
