/**
 * F1-04：把对话提取出的需求归一化为冻结的 `Requirement`。
 *
 * 输入来自 LLM 的结构化结果，因此本函数按 unknown 防守：
 *  - 预算、用途、目标分辨率缺失时返回 `needInput`，不替用户假设；
 *  - 非法值只进入 issues，不静默丢弃；
 *  - 偏好缺省采用保守策略，并在 assumptions 中明说。
 */

import type { CoreCategory, Requirement, Usage } from "../model/index.ts";

const USAGES: readonly Usage[] = [
  "gaming",
  "esports",
  "videoEditing",
  "threeD",
  "coding",
  "aiInference",
  "office",
  "streaming",
];

const CORE_CATEGORIES: readonly CoreCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];

export interface RequirementNormalization {
  status: "ready" | "needInput";
  requirement: Requirement | null;
  /** 面向用户的补充问题；缺失必需项时非空。 */
  questions: string[];
  /** 输入中的非法值或无法采纳项。 */
  issues: string[];
  /** 为保守推进而采用的策略默认值。 */
  assumptions: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value.map((item) => (item as string).trim()).filter(Boolean);
}

function normalizeUsageWeights(value: unknown, issues: string[]): Partial<Record<Usage, number>> {
  if (!isRecord(value)) return {};
  const out: Partial<Record<Usage, number>> = {};
  for (const [usage, rawWeight] of Object.entries(value)) {
    if (!USAGES.includes(usage as Usage)) {
      issues.push(`未知用途 ${JSON.stringify(usage)}，未纳入权重。`);
      continue;
    }
    if (typeof rawWeight !== "number" || !Number.isFinite(rawWeight) || rawWeight <= 0) {
      issues.push(`用途 ${usage} 的权重必须是大于 0 的有限数字。`);
      continue;
    }
    out[usage as Usage] = rawWeight;
  }
  const total = Object.values(out).reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return {};
  return Object.fromEntries(
    (Object.entries(out) as Array<[Usage, number]>).map(([usage, weight]) => [
      usage,
      weight / total,
    ]),
  ) as Partial<Record<Usage, number>>;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  field: string,
  issues: string[],
): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string" && allowed.includes(value as T)) return value as T;
  issues.push(`${field} 的值 ${JSON.stringify(value)} 非法，按 ${fallback} 处理。`);
  return fallback;
}

/**
 * 归一化需求。只有预算、用途权重、目标分辨率三项都有效时才返回 ready。
 */
export function normalizeRequirement(input: unknown): RequirementNormalization {
  const issues: string[] = [];
  const questions: string[] = [];
  const assumptions: string[] = [];
  if (!isRecord(input)) {
    return {
      status: "needInput",
      requirement: null,
      questions: ["请先提供主机预算、主要用途和目标分辨率。"],
      issues: ["需求输入不是对象。"],
      assumptions: [],
    };
  }

  const budgetCents =
    typeof input.budgetCents === "number" &&
    Number.isInteger(input.budgetCents) &&
    input.budgetCents > 0
      ? input.budgetCents
      : null;
  if (budgetCents === null) {
    questions.push("主机预算多少？请说明是否包含显示器、键鼠等外设。");
    issues.push("budgetCents 必须是正整数（单位：分）。");
  }

  const usageWeights = normalizeUsageWeights(input.usageWeights, issues);
  if (Object.keys(usageWeights).length === 0) {
    questions.push("这台电脑主要用来做什么？例如游戏、视频剪辑、三维制作、编程或办公。");
  }

  const resolutions = ["1080p", "1440p", "4K", "unspecified"] as const;
  const hasValidResolution =
    typeof input.targetResolution === "string" &&
    resolutions.includes(input.targetResolution as (typeof resolutions)[number]);
  const targetResolution = hasValidResolution
    ? (input.targetResolution as (typeof resolutions)[number])
    : "unspecified";
  if (!hasValidResolution) {
    if (input.targetResolution !== undefined && input.targetResolution !== null) {
      issues.push(
        `targetResolution 的值 ${JSON.stringify(input.targetResolution)} 非法，必须重新确认。`,
      );
    }
    questions.push("显示器目标分辨率是多少？游戏用途还需要说明目标刷新率。");
  }

  let targetRefreshHz: number | null = null;
  if (input.targetRefreshHz !== undefined && input.targetRefreshHz !== null) {
    if (
      typeof input.targetRefreshHz === "number" &&
      Number.isFinite(input.targetRefreshHz) &&
      input.targetRefreshHz > 0
    ) {
      targetRefreshHz = input.targetRefreshHz;
    } else {
      issues.push("targetRefreshHz 必须是大于 0 的有限数字或 null。");
    }
  }

  const softwareRaw = input.software;
  const software = softwareRaw === undefined ? [] : stringArray(softwareRaw);
  if (software === null) {
    issues.push("software 必须是字符串数组。");
  }

  const reuseRaw = input.reuseCategories;
  const reuseCategories: CoreCategory[] = [];
  if (Array.isArray(reuseRaw)) {
    for (const value of reuseRaw) {
      if (typeof value !== "string" || !CORE_CATEGORIES.includes(value as CoreCategory)) {
        issues.push(`未知或不可复用的品类 ${JSON.stringify(value)}。`);
      } else if (!reuseCategories.includes(value as CoreCategory)) {
        reuseCategories.push(value as CoreCategory);
      }
    }
  } else if (reuseRaw !== undefined) {
    issues.push("reuseCategories 必须是品类字符串数组。");
  }

  const constraintsRaw = isRecord(input.constraints) ? input.constraints : {};
  if (input.constraints !== undefined && !isRecord(input.constraints)) {
    issues.push("constraints 必须是对象，已按保守默认值处理。");
  }
  const parsedBrandAvoid = stringArray(constraintsRaw.brandAvoid);
  const brandAvoid = parsedBrandAvoid ?? [];
  if (constraintsRaw.brandAvoid !== undefined && parsedBrandAvoid === null) {
    issues.push("constraints.brandAvoid 必须是字符串数组。");
  }

  if (constraintsRaw.silent !== undefined && typeof constraintsRaw.silent !== "boolean") {
    issues.push("constraints.silent 必须是布尔值。");
  }
  if (constraintsRaw.needWifi !== undefined && typeof constraintsRaw.needWifi !== "boolean") {
    issues.push("constraints.needWifi 必须是布尔值。");
  }
  if (constraintsRaw.acceptUsed !== undefined && typeof constraintsRaw.acceptUsed !== "boolean") {
    issues.push("constraints.acceptUsed 必须是布尔值。");
  }
  if (
    constraintsRaw.rgbEcosystem !== undefined &&
    constraintsRaw.rgbEcosystem !== null &&
    typeof constraintsRaw.rgbEcosystem !== "string"
  ) {
    issues.push("constraints.rgbEcosystem 必须是字符串、null 或省略。");
  }
  if (
    constraintsRaw.region !== undefined &&
    (typeof constraintsRaw.region !== "string" || constraintsRaw.region.trim() === "")
  ) {
    issues.push("constraints.region 必须是非空字符串。");
  }

  const budgetFlexibility = oneOf(
    input.budgetFlexibility,
    ["hard", "flexible10", "flexible20", "unlimited"] as const,
    "hard",
    "budgetFlexibility",
    issues,
  );
  const upgradeIntent = oneOf(
    input.upgradeIntent,
    ["oneShot", "leaveHeadroom"] as const,
    "oneShot",
    "upgradeIntent",
    issues,
  );
  const timeWindow = oneOf(
    input.timeWindow,
    ["buyNow", "canWait", "urgent"] as const,
    "buyNow",
    "timeWindow",
    issues,
  );
  const sizeLimit = oneOf(
    constraintsRaw.sizeLimit,
    ["none", "matx", "itx"] as const,
    "none",
    "constraints.sizeLimit",
    issues,
  );
  const colorTheme = oneOf(
    constraintsRaw.colorTheme,
    ["any", "white", "black"] as const,
    "any",
    "constraints.colorTheme",
    issues,
  );

  if (input.budgetFlexibility === undefined) {
    assumptions.push("未说明预算弹性，按硬预算处理，方案不自动超预算。");
  }
  if (input.software === undefined) assumptions.push("未列出具体软件，按通用用途需求处理。");
  if (input.reuseCategories === undefined) assumptions.push("未说明旧件复用，按不复用估算。");
  if (input.upgradeIntent === undefined) assumptions.push("未说明升级计划，按一次性购买处理。");
  if (input.timeWindow === undefined) assumptions.push("未说明购买时间，按当前购买处理。");
  if (constraintsRaw.region === undefined) assumptions.push("未说明地区，按中国大陆在售信息检索。");

  if (budgetCents === null || Object.keys(usageWeights).length === 0 || !hasValidResolution) {
    return {
      status: "needInput",
      requirement: null,
      questions,
      issues,
      assumptions,
    };
  }

  return {
    status: "ready",
    requirement: {
      budgetCents,
      budgetFlexibility,
      usageWeights,
      targetResolution,
      targetRefreshHz,
      software: software ?? [],
      reuseCategories,
      upgradeIntent,
      timeWindow,
      constraints: {
        silent: typeof constraintsRaw.silent === "boolean" ? constraintsRaw.silent : false,
        sizeLimit,
        colorTheme,
        rgbEcosystem:
          typeof constraintsRaw.rgbEcosystem === "string" ? constraintsRaw.rgbEcosystem : null,
        needWifi: typeof constraintsRaw.needWifi === "boolean" ? constraintsRaw.needWifi : false,
        acceptUsed:
          typeof constraintsRaw.acceptUsed === "boolean" ? constraintsRaw.acceptUsed : false,
        brandAvoid,
        region: typeof constraintsRaw.region === "string" ? constraintsRaw.region : "CN",
      },
    },
    questions,
    issues,
    assumptions,
  };
}
