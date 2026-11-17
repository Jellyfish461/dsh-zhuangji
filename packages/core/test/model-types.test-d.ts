/**
 * 类型级证明（10 号契约 §11.3 / 20 号文档 §7 T7）：
 * 用 @ts-expect-error 断言「错误的状态无法被表示」。
 * 本文件不参与 vitest 运行时执行，由 `pnpm typecheck`（tsc --noEmit）负责校验。
 *
 * ⚠️ 关于 T7「priceCents: 0 不可赋值」的说明：
 * 10 号契约 §1.2 把 Cents 冻结为 `type Cents = number`（非 branded），
 * 因此字面量 0 在类型上合法 ——「0 不得表示缺失」只能作为运行时/审查约定，
 * 由 money.ts 与 report 层保证不产生「缺失=0」的值。
 * 本文件改用类型上真正不可表示的写法（undefined / ""）做编译期断言，
 * 其余枚举断言与 §11.3 一致。
 */

import type {
  BuildItem,
  Cents,
  GeneratedOption,
  MatchConfidence,
  MotherboardSpecs,
  PriceChannel,
  Severity,
} from "../src/model/index.ts";

const okItem: BuildItem = {
  category: "psu",
  quantity: 1,
  partId: null,
  rawText: "金牌电源",
  matchConfidence: "none",
  matchCandidates: [],
  priceCents: null,
  priceRefs: [],
};

// 合法形状：未匹配（partId null）+ 未获取价格（null）可通过类型
export const okBuildItem = okItem;
export const okCents: Cents = 1029900;

export const okGenerationTier: GeneratedOption["tier"] = "balanced";

// 缺失值不得用 undefined 表示（契约 §1.4：undefined 是「未提供」，不是「已知未知」）
// @ts-expect-error undefined 不能赋给 Cents | null（缺失必须是显式 null）
export const badUndefined: BuildItem = { ...okItem, priceCents: undefined };

// 缺失值不得用 "" 表示（契约 §1.4 明令禁止）
// @ts-expect-error 空字符串不能赋给 Cents | null
export const badEmptyString: BuildItem = { ...okItem, priceCents: "" };

// 价格渠道枚举外（§11.3 例 2）
// @ts-expect-error "flash_sale" 不在 PriceChannel 联合内
export const badChannel: PriceChannel = "flash_sale";

// 匹配置信度枚举外
// @ts-expect-error "maybe" 不在 MatchConfidence 联合内
export const badConfidence: MatchConfidence = "maybe";

// 主板板型枚举外
// @ts-expect-error "SSI-EEB" 不在 formFactor 联合内
export const badFormFactor: MotherboardSpecs["formFactor"] = "SSI-EEB";

// 严重级别枚举外
// @ts-expect-error "fatal" 不在 Severity 联合内
export const badSeverity: Severity = "fatal";

// 生成档位枚举外
// @ts-expect-error "premium" 不在 GeneratedOption["tier"] 联合内
export const badGenerationTier: GeneratedOption["tier"] = "premium";
