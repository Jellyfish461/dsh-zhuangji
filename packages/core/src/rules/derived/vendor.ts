/**
 * F2-05：整机配置中的常见核对项。
 *
 * 这些是风险提示，不是质量判定：
 *  - QLC 并非在所有用途下都不可用，只提醒核对持续写入与 TBW；
 *  - 80Plus 白牌只说明效率认证档位，不说明用料、保护与保修；
 *  - 明确写“无风扇/被动散热”时，提醒确认 CPU/GPU 散热与机箱风道。
 */

import type { DerivedRule } from "../../model/index.ts";
import { indexOfPart, itemsOfCategory, partOf, pick } from "../engine.ts";

const UPDATED_AT = "2026-10-21T00:00:00+08:00";
const PASSIVE_FAN_PATTERN = /(无风扇|不含风扇|无随附风扇|被动散热)/;

/** S · QLC 存储写入特性核对（边界：storage.nand === "QLC"）。 */
export const qlcStorageRisk: DerivedRule = {
  id: "storage.qlc-write-check",
  category: "S",
  severity: "warning",
  kind: "derived",
  // 风险核对项：nand 缺失时不做提示，也不新增 specMissing 缺口。
  requires: [],
  evaluate: (build, parts) => {
    for (const itemIndex of itemsOfCategory(build, "storage")) {
      const storage = parts.byItemIndex[itemIndex];
      if (!storage || storage.specs.kind !== "storage") continue;
      if (pick(storage.specs.nand) !== "QLC") continue;
      return { subjectItemIndexes: [itemIndex] };
    }
    return null;
  },
  message: "该硬盘标注为 QLC。QLC 与 TLC 的写入特性不同，持续大量写入时体验和耐久取决于具体型号。",
  advice:
    "请核对实测持续写入速度、SLC 缓存大小和保修 TBW；若经常写大文件，优先比较同价位 TLC 型号。",
  updatedAt: UPDATED_AT,
};

/** S · 白牌效率档位核对（边界：psu.efficiency === "80Plus"）。 */
export const whitePsuRisk: DerivedRule = {
  id: "psu.white-tier-check",
  category: "S",
  severity: "warning",
  kind: "derived",
  // 风险核对项：efficiency 缺失由其他硬性规则/缺口负责，这里不重复记账。
  requires: [],
  evaluate: (_build, parts) => {
    const psu = partOf(parts, "psu");
    if (!psu || psu.specs.kind !== "psu") return null;
    if (pick(psu.specs.efficiency) !== "80Plus") return null;
    return {
      subjectItemIndexes: [indexOfPart(_build, psu)],
      basis: "exact",
    };
  },
  message: "该电源只标注 80Plus（白牌）效率档位，不能据此判断用料、保护、纹波与售后。",
  advice: "请向卖家索要电源的具体品牌型号、完整保护清单和质保年限，再核对独立评测与售后口碑。",
  updatedAt: UPDATED_AT,
};

/** S · 明确无风扇/被动散热时的风道核对（边界：配置单原文明确出现对应表述）。 */
export const passiveCoolingRisk: DerivedRule = {
  id: "cooling.passive-check",
  category: "S",
  severity: "warning",
  kind: "derived",
  requires: [],
  evaluate: (build) => {
    const indexes = build.items.flatMap((item, index) =>
      PASSIVE_FAN_PATTERN.test(item.rawText) ? [index] : [],
    );
    if (indexes.length === 0) return null;
    return { subjectItemIndexes: indexes };
  },
  message:
    "配置单明确写了无风扇或被动散热；这不一定不能买，但散热余量取决于具体功耗、散热器与机箱风道。",
  advice:
    "请核对 CPU/GPU 功耗、散热器支持的被动解热能力、机箱进排风与夏季室温；高负载用途应要求实测温度证明。",
  updatedAt: UPDATED_AT,
};

export const vendorRiskRules: DerivedRule[] = [qlcStorageRisk, whitePsuRisk, passiveCoolingRisk];
