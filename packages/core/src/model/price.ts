/** 价格观测（10 号契约 §5.1 / §5.2） */

import type { Cents } from "./common.ts";
import type { EvidenceGrade } from "./evidence.ts";
import type { VariantKey } from "./variant.ts";

export type PriceChannel =
  | "list" // 标价
  | "promo" // 活动价 / 秒杀
  | "coupon" // 券后价（已扣券）
  | "subsidy" // 百亿补贴等平台补贴价
  | "bundle" // 套装价（需折算到单件）
  | "member" // 会员价
  | "used"; // 二手/散片

export interface PriceObservation {
  id: string;
  partId: string | null; // 型号未匹配时可为 null
  variantKey: VariantKey | null;

  /** 平台标识 */
  platform: Platform;
  channel: PriceChannel;
  /** 金额（分）。这是存储单位，见 §1.2 */
  amountCents: Cents;

  couponThresholdCents: Cents | null;
  couponExpiresAt: string | null;
  bundleNote: string | null;

  /** 库存状态是价格的一部分：无货的 ¥X ≠ 有货的 ¥X */
  stock: "inStock" | "outOfStock" | "unknown";

  /** 🚨 采集时间，必填。没有时间戳的价格视为无效 */
  observedAt: string;

  sourceId: PriceSourceId;
  sourceUrl: string;
  grade: EvidenceGrade;

  /** 商品标题原文，供抽取器回溯与人工核对 */
  rawTitle: string;
}

export type Platform = "jd" | "tmall" | "pdd" | "taobao" | "aggregator" | "manual";

export type PriceSourceId =
  | "smzdm" // 什么值得买
  | "zol" // 中关村在线
  | "pconline" // 太平洋科技（v1.1 新增）
  | "gwdang" // 购物党
  | "jd-union" // 京东联盟（官方 API）
  | "tbk" // 淘宝客
  | "pdd-ddk" // 多多进宝
  | "user-input";
// 🚫 "manmanbuy" 已被排除，见 05 文档 §3
