/** 需求（10 号契约 §4.1） */

import type { Cents } from "./common.ts";
import type { CoreCategory } from "./category.ts";

export interface Requirement {
  /** 主机预算（不含显示器/外设），单位分 */
  budgetCents: Cents;
  /** 预算弹性 */
  budgetFlexibility: "hard" | "flexible10" | "flexible20" | "unlimited";

  /** 用途权重，键为用途，值为 0–1，归一化后求和为 1 */
  usageWeights: Partial<Record<Usage, number>>;

  /** 显示目标 —— 决定 GPU 档位 */
  targetResolution: "1080p" | "1440p" | "4K" | "unspecified";
  targetRefreshHz: number | null;

  /** 具体软件（部分软件吃单核/显存/NVENC） */
  software: string[];

  /** 可复用的旧件品类 */
  reuseCategories: CoreCategory[];

  upgradeIntent: "oneShot" | "leaveHeadroom";
  timeWindow: "buyNow" | "canWait" | "urgent";

  constraints: BuildConstraints;
}

export type Usage =
  | "gaming"
  | "esports"
  | "videoEditing"
  | "threeD"
  | "coding"
  | "aiInference"
  | "office"
  | "streaming";

export interface BuildConstraints {
  silent: boolean;
  sizeLimit: "none" | "matx" | "itx";
  colorTheme: "any" | "white" | "black";
  rgbEcosystem: string | null;
  needWifi: boolean;
  acceptUsed: boolean; // 是否接受二手/散片/工包
  brandAvoid: string[]; // 用户避雷品牌
  region: string; // 影响价格与售后
}
