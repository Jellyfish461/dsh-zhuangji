/** F1 联网搜索计划：把轻量预算策略转成可直接执行的平台搜索任务。 */

import type { CoreCategory, Requirement, Usage } from "../model/index.ts";
import { allocateBudget } from "./budget.ts";
import { MARKET_SEARCH_TARGETS, PRICE_MAX_AGE_HOURS, type MarketSearchTarget } from "./market.ts";

const USAGE_LABEL: Record<Usage, string> = {
  gaming: "游戏",
  esports: "电竞",
  videoEditing: "视频剪辑",
  threeD: "三维制作",
  coding: "编程开发",
  aiInference: "AI 推理",
  office: "办公",
  streaming: "直播",
};

export interface SearchPlanTask {
  category: CoreCategory;
  plannedCents: number;
  minCents: number;
  maxCents: number;
  query: string;
}

export interface GenerationSearchPlan {
  version: string;
  status: "ready" | "infeasible";
  asOf: string;
  minimumPlanningBudgetCents: number;
  platforms: MarketSearchTarget[];
  priceMaxAgeHours: number;
  candidateFields: string[];
  anchorTasks: SearchPlanTask[];
  componentTasks: SearchPlanTask[];
  rules: string[];
}

function usageSummary(requirement: Requirement): string {
  return (Object.entries(requirement.usageWeights) as Array<[Usage, number]>)
    .filter(([, weight]) => weight > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([usage, weight]) => `${USAGE_LABEL[usage]}${Math.round(weight * 100)}%`)
    .join("、");
}

function taskFor(
  allocation: ReturnType<typeof allocateBudget>,
  category: CoreCategory,
  query: string,
): SearchPlanTask {
  const categoryAllocation = allocation.allocations.find((entry) => entry.category === category);
  if (!categoryAllocation) throw new Error(`预算策略缺少品类 ${category}`);
  return {
    category,
    plannedCents: categoryAllocation.plannedCents,
    minCents: categoryAllocation.minCents,
    maxCents: categoryAllocation.maxCents,
    query,
  };
}

export function createGenerationSearchPlan(
  requirement: Requirement,
  now = new Date().toISOString(),
): GenerationSearchPlan {
  const usage = usageSummary(requirement);
  const resolution =
    requirement.targetResolution === "unspecified" ? "通用分辨率" : requirement.targetResolution;
  const allocation = allocateBudget(requirement);
  const base = {
    version: "f1-market-search-plan@0.1.0",
    asOf: now,
    minimumPlanningBudgetCents: allocation.minimumPlanningBudgetCents,
    platforms: [...MARKET_SEARCH_TARGETS],
    priceMaxAgeHours: PRICE_MAX_AGE_HOURS,
    candidateFields: [
      "category",
      "brand",
      "model",
      "rawText",
      "priceCents",
      "declared 关键规格",
      "offer.platform",
      "offer.sourceUrl 商品详情页",
      "offer.sourceQuote 逐字价格",
      "offer.observedAt 24 小时内",
      "offer.authority S1/S2",
      "offer.priceGrade E1/E2/E3",
    ],
  };
  if (allocation.status === "infeasible") {
    return {
      ...base,
      status: "infeasible",
      anchorTasks: [],
      componentTasks: [],
      rules: [
        `当前预算低于粗略最低规划预算 ${allocation.minimumPlanningBudgetCents} 分；先调整预算，不要搜索后硬凑超预算方案。`,
      ],
    };
  }
  return {
    ...base,
    status: "ready",
    anchorTasks: [
      taskFor(
        allocation,
        "cpu",
        `在京东、淘宝/天猫、拼多多、抖音商城分别搜索 ${usage} ${resolution} 当前在售 CPU；输出盒装/散片、品牌、完整型号、关键规格和商品页实时价格`,
      ),
      taskFor(
        allocation,
        "gpu",
        `在京东、淘宝/天猫、拼多多、抖音商城分别搜索 ${usage} ${resolution} 当前在售显卡；输出品牌、完整非公型号、显存、长度、供电、功耗和商品页实时价格`,
      ),
    ],
    componentTasks: [
      taskFor(
        allocation,
        "motherboard",
        "围绕已选 CPU 搜索插槽和内存代际兼容的主板品牌型号与实时价",
      ),
      taskFor(
        allocation,
        "memory",
        "搜索与主板兼容的双通道套条，记录代数、容量组成、频率、时序与实时价",
      ),
      taskFor(
        allocation,
        "storage",
        "搜索明确品牌型号的 NVMe/SATA 硬盘，记录容量、NAND、DRAM、TBW 与实时价",
      ),
      taskFor(
        allocation,
        "psu",
        "搜索明确品牌型号的电源，记录额定功率、认证、原生接口、长度与实时价",
      ),
      taskFor(
        allocation,
        "cooler",
        "搜索支持 CPU 插槽且尺寸兼容的散热器，记录类型、高度/冷排、解热能力与实时价",
      ),
      taskFor(
        allocation,
        "case",
        "搜索支持主板板型、显卡长度和散热器限高的机箱，记录完整品牌型号与实时价",
      ),
    ],
    rules: [
      "先搜 CPU/GPU 并确定锚件，再搜其余六类；不得跳过任何品类直接给方案。",
      "最终成交价只接受京东、淘宝、天猫、拼多多、抖音商城的商品详情页。",
      "什么值得买只用于发现型号和价格线索，不能作为最终成交价来源。",
      `报价采集时间必须在 ${PRICE_MAX_AGE_HOURS} 小时内；超过时限需重新打开商品页采集。`,
      "品牌、完整型号、平台、商品 URL、逐字价格引用缺一不可。",
      "工具返回 infeasible 或缺少品类时继续搜索并重试，不得自行编写泛化配置单。",
    ],
  };
}
