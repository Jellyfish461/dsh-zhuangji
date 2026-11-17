/**
 * 将体检缺口转换成可执行的联网核查任务。
 *
 * LLM 不应先要求用户补官网参数。工具先按“品类 + 型号”去重，列出每件仍需
 * S1/S2 回执覆盖的硬字段；模型据此执行 web_search -> zhuangji_verify_spec。
 */

import type { Build, BuildItem, CoreCategory, SpecObservationInput } from "../model/index.ts";

const RESEARCH_FIELDS: Record<CoreCategory, readonly string[]> = {
  cpu: ["socket", "tdpW", "pl2W", "memoryTypes", "hasIgpu"],
  motherboard: ["socket", "formFactor", "memoryType", "memorySlots", "m2Slots"],
  gpu: ["lengthMm", "thicknessSlots", "powerConnectors", "tdpW"],
  memory: ["memoryType", "kitCount", "perStickGb"],
  storage: ["interface", "capacityGb"],
  psu: ["wattageW", "connectors", "lengthMm"],
  cooler: ["type", "supportedSockets", "tdpRatingW"],
  case: ["supportedFormFactors", "maxGpuLengthMm", "maxCoolerHeightMm", "radiatorSupport"],
};

const FIELD_LABELS: Record<string, string> = {
  socket: "插槽",
  tdpW: "TDP 功耗",
  pl2W: "PL2 功耗",
  memoryTypes: "支持内存类型",
  hasIgpu: "是否带核显",
  formFactor: "板型",
  memoryType: "内存类型",
  memorySlots: "内存插槽数",
  m2Slots: "M.2 插槽数",
  lengthMm: "长度",
  thicknessSlots: "厚度槽位",
  powerConnectors: "供电接口",
  kitCount: "套装条数",
  perStickGb: "单条容量",
  interface: "接口",
  capacityGb: "容量",
  wattageW: "额定功率",
  connectors: "供电接口清单",
  type: "散热类型",
  supportedSockets: "支持插槽",
  tdpRatingW: "解热能力",
  supportedFormFactors: "支持板型",
  maxGpuLengthMm: "显卡限长",
  maxCoolerHeightMm: "散热限高",
  radiatorSupport: "冷排支持",
  radiatorSizeMm: "冷排规格",
  heightMm: "风冷高度",
};

export interface ResearchTarget {
  category: CoreCategory;
  /** 用于 zhuangji_verify_spec.member.targetRawText；必须与配置项原文完全一致。 */
  targetRawText: string;
  modelHint: string;
  missingFields: string[];
  fieldLabels: string[];
  query: string;
  instructions: string;
}

function compact(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function isCoreCategory(category: BuildItem["category"]): category is CoreCategory {
  return Object.prototype.hasOwnProperty.call(RESEARCH_FIELDS, category);
}

function fieldsFor(item: BuildItem): readonly string[] {
  if (!isCoreCategory(item.category)) return [];
  const base = [...RESEARCH_FIELDS[item.category]];
  const coolerType = item.declared?.type;
  if (item.category === "cooler") {
    if (coolerType === "air") base.push("heightMm");
    else if (coolerType === "aio") base.push("radiatorSizeMm");
  }
  return [...new Set(base)];
}

function modelHint(rawText: string): string {
  return rawText.split(/[;；]/, 1)[0]?.trim() || rawText.trim();
}

/**
 * 生成去重后的核查任务。只有 S1/S2 回执覆盖的字段才算已解决；
 * 原文声明仍会保留为体检依据，但不会阻止模型继续查官网。
 */
export function buildResearchTargets(
  build: Build,
  observations: readonly SpecObservationInput[] = [],
): ResearchTarget[] {
  const strongByItem = new Map<number, Set<string>>();
  for (const observation of observations) {
    if (observation.authority !== "S1-official" && observation.authority !== "S2-curated") {
      continue;
    }
    const fields = strongByItem.get(observation.itemIndex) ?? new Set<string>();
    fields.add(observation.field);
    strongByItem.set(observation.itemIndex, fields);
  }

  const unique = new Map<string, ResearchTarget>();
  build.items.forEach((item, itemIndex) => {
    if (!isCoreCategory(item.category)) return;
    const strong = strongByItem.get(itemIndex) ?? new Set<string>();
    const missingFields = fieldsFor(item).filter((field) => !strong.has(field));
    if (missingFields.length === 0) return;
    const key = `${item.category}:${compact(item.rawText)}`;
    if (unique.has(key)) return;
    const fieldLabels = missingFields.map((field) => FIELD_LABELS[field] ?? field);
    const hint = modelHint(item.rawText);
    unique.set(key, {
      category: item.category,
      targetRawText: item.rawText,
      modelHint: hint,
      missingFields,
      fieldLabels,
      query: `${hint} 官方规格 ${fieldLabels.join(" ")}`,
      instructions:
        `先 web_search，再打开单型号官网/官方规格页；用 zhuangji_verify_spec 提交 ` +
        `{ category: "${item.category}", targetRawText: ${JSON.stringify(item.rawText)}, ` +
        `model: "${hint}", observations: ${JSON.stringify(
          missingFields.map((field) => ({ field, value: "<页面数值>", sourceQuote: "<页面原句>" })),
        )}。找不到才记录缺口。`,
    });
  });
  return [...unique.values()].sort(
    (left, right) =>
      left.category.localeCompare(right.category) ||
      left.targetRawText.localeCompare(right.targetRawText),
  );
}
