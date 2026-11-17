/**
 * 派生规则统一出口（20 号文档 §4 定义 R1–R16；R8 已按 T-0.1 删除，现存 15 条）。
 * 全部是规格字段的纯函数。手工知识规则（manual/）属 M1，今天不实现。
 */

import type { DerivedRule } from "../../model/index.ts";
import { cpuMbRules } from "./cpu-mb.ts";
import { coolerRules } from "./cooler.ts";
import { formfactorRules } from "./formfactor.ts";
import { gpuCaseRules } from "./gpu-case.ts";
import { memoryRules } from "./memory.ts";
import { psuRules } from "./psu.ts";
import { vendorRiskRules } from "./vendor.ts";
import { rangeRules } from "../range/index.ts";

/** MVP-0 现存 15 条派生规则（R1–R16，R8 已删） */
export const derivedRules: DerivedRule[] = [
  ...cpuMbRules, // R1–R2
  ...memoryRules, // R3–R6
  ...gpuCaseRules, // R7
  ...coolerRules, // R9–R12
  ...psuRules, // R13–R14
  ...formfactorRules, // R15–R16
  ...vendorRiskRules, // F2-05：常见减配/核对项
  ...rangeRules, // R17+：档位区间判定（basis=estimated）
];

/** 规则库版本（写入 EvidenceLayer.rulesVersion，供审计） */
export const RULES_VERSION = "mvp0-derived-rules@0.1.0";
