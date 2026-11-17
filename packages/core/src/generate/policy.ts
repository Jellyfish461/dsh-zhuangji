/**
 * F1-00 至 F1-03：轻量策略表。
 *
 * 不存具体 SKU、商家或价格。数值只用于预算分配、目标档位和锚件顺序，
 * 全部是 `estimated` 规划口径，不能作为市场事实或成品报价展示。
 */

import type { CoreCategory, Cents, Requirement, Usage } from "../model/index.ts";

export interface PolicyMeta {
  version: string;
  updatedAt: string;
  basis: "estimated";
  source: string;
  boundaryFields: string[];
}

export type UsageShareProfile = Record<CoreCategory, number>;

export const TARGET_PERF_POLICY = {
  meta: {
    version: "f1-target-perf@0.1.0-estimated",
    updatedAt: "2026-10-21",
    basis: "estimated",
    source: "内置用途/分辨率规划口径（不是跑分或市场数据）",
    boundaryFields: ["usageWeights", "targetResolution"],
  } satisfies PolicyMeta,
  cpuMinimum: {
    gaming: { cores: 6, threads: 12 },
    esports: { cores: 6, threads: 12 },
    videoEditing: { cores: 8, threads: 16 },
    threeD: { cores: 8, threads: 16 },
    coding: { cores: 6, threads: 12 },
    aiInference: { cores: 6, threads: 12 },
    office: { cores: 4, threads: 8 },
    streaming: { cores: 8, threads: 16 },
  } satisfies Record<Usage, { cores: number; threads: number }>,
  gpuMinimumVramGb: {
    gaming: { "1080p": 8, "1440p": 12, "4K": 16, fallback: 12 },
    esports: { "1080p": 8, "1440p": 8, "4K": 12, fallback: 8 },
    videoEditing: { "1080p": 8, "1440p": 12, "4K": 16, fallback: 12 },
    threeD: { "1080p": 8, "1440p": 12, "4K": 16, fallback: 12 },
    coding: { "1080p": 4, "1440p": 8, "4K": 8, fallback: 8 },
    aiInference: { "1080p": 12, "1440p": 16, "4K": 24, fallback: 16 },
    office: { "1080p": 4, "1440p": 4, "4K": 8, fallback: 4 },
    streaming: { "1080p": 8, "1440p": 12, "4K": 16, fallback: 12 },
  } satisfies Record<Usage, { "1080p": number; "1440p": number; "4K": number; fallback: number }>,
} as const;

export const USAGE_BUDGET_POLICY = {
  meta: {
    version: "f1-budget-policy@0.1.0-estimated",
    updatedAt: "2026-10-21",
    basis: "estimated",
    source: "内置用途预算比例（不是市场报价）",
    boundaryFields: ["usageWeights", "budgetFlexibility"],
  } satisfies PolicyMeta,
  shares: {
    gaming: {
      cpu: 20,
      motherboard: 9,
      gpu: 40,
      memory: 8,
      storage: 8,
      psu: 7,
      cooler: 5,
      case: 3,
    },
    esports: {
      cpu: 30,
      motherboard: 9,
      gpu: 32,
      memory: 8,
      storage: 8,
      psu: 7,
      cooler: 4,
      case: 2,
    },
    videoEditing: {
      cpu: 30,
      motherboard: 9,
      gpu: 20,
      memory: 13,
      storage: 15,
      psu: 6,
      cooler: 4,
      case: 3,
    },
    threeD: {
      cpu: 25,
      motherboard: 9,
      gpu: 30,
      memory: 13,
      storage: 10,
      psu: 6,
      cooler: 4,
      case: 3,
    },
    coding: {
      cpu: 35,
      motherboard: 10,
      gpu: 10,
      memory: 16,
      storage: 15,
      psu: 6,
      cooler: 4,
      case: 4,
    },
    aiInference: {
      cpu: 15,
      motherboard: 7,
      gpu: 50,
      memory: 10,
      storage: 7,
      psu: 5,
      cooler: 3,
      case: 3,
    },
    office: {
      cpu: 28,
      motherboard: 11,
      gpu: 8,
      memory: 12,
      storage: 22,
      psu: 8,
      cooler: 6,
      case: 5,
    },
    streaming: {
      cpu: 26,
      motherboard: 8,
      gpu: 30,
      memory: 10,
      storage: 12,
      psu: 6,
      cooler: 5,
      case: 3,
    },
  } satisfies Record<Usage, UsageShareProfile>,
  minimumCents: {
    gaming: 300000,
    esports: 400000,
    videoEditing: 500000,
    threeD: 600000,
    coding: 350000,
    aiInference: 800000,
    office: 180000,
    streaming: 450000,
  } satisfies Record<Usage, Cents>,
  flexMultiplier: {
    hard: 1,
    flexible10: 1.1,
    flexible20: 1.2,
    unlimited: 1,
  } satisfies Record<Requirement["budgetFlexibility"], number>,
} as const;

export const BALANCE_POLICY = {
  meta: {
    version: "f1-balance-policy@0.1.0-estimated",
    updatedAt: "2026-10-21",
    basis: "estimated",
    source: "内置 CPU/GPU 平衡边界（不是跑分排名）",
    boundaryFields: ["usageWeights", "targetResolution"],
  } satisfies PolicyMeta,
  anchorRule: "planned-share-desc" as const,
} as const;
