/**
 * F1-07：围绕 CPU/GPU 锚件校验其余件、剪掉已确认不兼容组合，并生成可交 F3 的 Build。
 *
 * 候选仍来自运行时 DSH 联网结果；这里不查库、不补价。
 */

import type {
  AuditReport,
  Build,
  BuildItem,
  CoreCategory,
  DeclaredSpecs,
  Part,
  PlatformTable,
  ReportContext,
  Requirement,
  Rule,
  SpecObservationInput,
} from "../model/index.ts";
import { NUMERIC_RANGES } from "../catalog/spec-observations.ts";
import { auditBuild } from "../report/audit.ts";
import { derivedRules } from "../rules/derived/index.ts";
import { checkPciePower } from "../rules/derived/power-connectors.ts";
import {
  sumCandidatePrices,
  type AnchorCombination,
  type AnchorSelection,
  type ValidatedAnchorCandidate,
} from "./anchors.ts";
import type { BudgetAllocation } from "./budget.ts";
import {
  validateReferencePrice,
  type ReferencePriceInput,
  type ValidatedReferencePrice,
} from "./reference.ts";

const COMPONENT_CATEGORIES = ["motherboard", "memory", "storage", "psu", "cooler", "case"] as const;
type ComponentCategory = (typeof COMPONENT_CATEGORIES)[number];

export const BUILD_BEAM_WIDTH = 200;

export interface ComponentCandidateInput {
  category: ComponentCategory;
  brand: string;
  model: string;
  rawText: string;
  partId?: string | null;
  priceCents: number | null;
  declared?: Record<string, unknown>;
  bundleId?: string | null;
  originIndex?: number | null;
  reference?: ReferencePriceInput | null;
}

export interface ValidatedComponentCandidate {
  category: ComponentCategory;
  brand: string;
  model: string;
  rawText: string;
  partId: string | null;
  priceCents: number;
  declared: Record<string, unknown>;
  bundleId: string | null;
  originIndex: number | null;
  reference: ValidatedReferencePrice;
}

export interface RejectedComponentCandidate {
  candidate: ComponentCandidateInput | ValidatedComponentCandidate;
  reason: string;
}

export interface RejectedBuildComposition {
  anchors: {
    cpu: string;
    gpu: string;
  };
  selected: Array<{ category: ComponentCategory; rawText: string }>;
  reasons: string[];
}

export interface ComposedBuildCandidate {
  anchor: AnchorCombination;
  parts: Array<ValidatedAnchorCandidate | ValidatedComponentCandidate>;
  build: Build;
  audit: AuditReport;
  totalPriceCents: number;
}

export interface BuildCompositionResult {
  candidates: ComposedBuildCandidate[];
  rejectedCandidates: RejectedComponentCandidate[];
  rejectedCompositions: RejectedBuildComposition[];
  missingCategories: ComponentCategory[];
  triedCompositions: number;
  beamWidth: number;
  truncated: boolean;
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectCandidate(
  rejected: RejectedComponentCandidate[],
  candidate: ComponentCandidateInput,
  reason: string,
): void {
  rejected.push({ candidate, reason });
}

function validateOffer(
  candidate: ComponentCandidateInput,
  rejected: RejectedComponentCandidate[],
  now: string,
): ValidatedReferencePrice | null {
  const validation = validateReferencePrice(candidate.reference, now);
  if (validation.price === null) {
    rejectCandidate(rejected, candidate, validation.reason ?? "参考价观察无效");
    return null;
  }
  return validation.price;
}

function numberField(
  declared: Record<string, unknown>,
  field: string,
  candidate: ComponentCandidateInput,
  rejected: RejectedComponentCandidate[],
): number | null {
  const value = declared[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    rejectCandidate(rejected, candidate, `declared.${field} 必须是数字（不要带单位）`);
    return null;
  }
  const range = NUMERIC_RANGES[field];
  if (range && (value < range[0] || value > range[1])) {
    rejectCandidate(
      rejected,
      candidate,
      `declared.${field} 的值 ${value} 超出合理范围 ${range[0]}–${range[1]}`,
    );
    return null;
  }
  return value;
}

function stringField(
  declared: Record<string, unknown>,
  field: string,
  candidate: ComponentCandidateInput,
  rejected: RejectedComponentCandidate[],
): string | null {
  const value = declared[field];
  if (typeof value !== "string" || value.trim() === "") {
    rejectCandidate(rejected, candidate, `declared.${field} 必须是非空字符串`);
    return null;
  }
  return value;
}

function stringArrayField(
  declared: Record<string, unknown>,
  field: string,
  candidate: ComponentCandidateInput,
  rejected: RejectedComponentCandidate[],
): string[] | null {
  const value = declared[field];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    rejectCandidate(rejected, candidate, `declared.${field} 必须是 string[]`);
    return null;
  }
  return value;
}

function numberArrayField(
  declared: Record<string, unknown>,
  field: string,
  candidate: ComponentCandidateInput,
  rejected: RejectedComponentCandidate[],
): number[] | null {
  const value = declared[field];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "number")) {
    rejectCandidate(rejected, candidate, `declared.${field} 必须是 number[]`);
    return null;
  }
  return value;
}

function validateComponentCandidate(
  candidate: ComponentCandidateInput,
  allocation: BudgetAllocation,
  rejected: RejectedComponentCandidate[],
  now: string,
): ValidatedComponentCandidate | null {
  if (!COMPONENT_CATEGORIES.includes(candidate.category)) {
    rejectCandidate(rejected, candidate, `category ${String(candidate.category)} 不是其余件品类`);
    return null;
  }
  if (typeof candidate.rawText !== "string" || candidate.rawText.trim() === "") {
    rejectCandidate(rejected, candidate, "rawText 必须保留候选的完整原文");
    return null;
  }
  if (typeof candidate.brand !== "string" || candidate.brand.trim() === "") {
    rejectCandidate(rejected, candidate, "brand 必须是明确品牌名");
    return null;
  }
  if (typeof candidate.model !== "string" || candidate.model.trim() === "") {
    rejectCandidate(rejected, candidate, "model 必须是明确商品型号");
    return null;
  }
  const reference = validateOffer(candidate, rejected, now);
  if (reference === null) return null;
  const bundleId =
    typeof candidate.bundleId === "string" && candidate.bundleId.trim() !== ""
      ? candidate.bundleId.trim()
      : null;
  const limit = allocation.allocations.find(
    (item) => item.category === candidate.category,
  )?.maxCents;
  if (bundleId === null && (limit === undefined || reference.cents > limit)) {
    rejectCandidate(
      rejected,
      candidate,
      `${candidate.category} 参考价超过该品类计划上限 ${limit ?? 0} 分`,
    );
    return null;
  }
  if (!isRecord(candidate.declared)) {
    rejectCandidate(rejected, candidate, "declared 必须包含联网核实的关键规格");
    return null;
  }
  const d = candidate.declared;
  let valid = true;
  switch (candidate.category) {
    case "motherboard":
      valid =
        stringField(d, "socket", candidate, rejected) !== null &&
        stringField(d, "chipset", candidate, rejected) !== null &&
        stringField(d, "formFactor", candidate, rejected) !== null &&
        stringField(d, "memoryType", candidate, rejected) !== null &&
        numberField(d, "memorySlots", candidate, rejected) !== null &&
        numberField(d, "m2Slots", candidate, rejected) !== null;
      break;
    case "memory":
      valid =
        stringField(d, "memoryType", candidate, rejected) !== null &&
        numberField(d, "totalCapacityGb", candidate, rejected) !== null &&
        numberField(d, "kitCount", candidate, rejected) !== null &&
        numberField(d, "perStickGb", candidate, rejected) !== null &&
        numberField(d, "speedMts", candidate, rejected) !== null;
      break;
    case "storage":
      valid =
        stringField(d, "interface", candidate, rejected) !== null &&
        numberField(d, "capacityGb", candidate, rejected) !== null;
      break;
    case "psu":
      valid =
        numberField(d, "wattageW", candidate, rejected) !== null &&
        numberField(d, "lengthMm", candidate, rejected) !== null &&
        stringArrayField(d, "connectors", candidate, rejected) !== null;
      break;
    case "cooler": {
      const type = stringField(d, "type", candidate, rejected);
      valid =
        type !== null &&
        numberField(d, "tdpRatingW", candidate, rejected) !== null &&
        stringArrayField(d, "supportedSockets", candidate, rejected) !== null;
      if (type === "air") valid = valid && numberField(d, "heightMm", candidate, rejected) !== null;
      if (type === "aio")
        valid = valid && numberField(d, "radiatorSizeMm", candidate, rejected) !== null;
      break;
    }
    case "case":
      valid =
        stringArrayField(d, "supportedFormFactors", candidate, rejected) !== null &&
        numberField(d, "maxGpuLengthMm", candidate, rejected) !== null &&
        numberField(d, "maxCoolerHeightMm", candidate, rejected) !== null &&
        numberArrayField(d, "radiatorSupport", candidate, rejected) !== null;
      break;
  }
  if (!valid) return null;
  return {
    category: candidate.category,
    brand: candidate.brand.trim(),
    model: candidate.model.trim(),
    rawText: candidate.rawText,
    partId: candidate.partId ?? null,
    priceCents: reference.cents,
    declared: d,
    bundleId,
    originIndex:
      typeof candidate.originIndex === "number" && Number.isInteger(candidate.originIndex)
        ? candidate.originIndex
        : null,
    reference,
  };
}

interface SpecCandidate {
  declared: Record<string, unknown>;
}

function numberValue(candidate: SpecCandidate, field: string): number {
  return Number(candidate.declared[field]);
}

function stringValue(candidate: SpecCandidate, field: string): string {
  return String(candidate.declared[field]);
}

function stringValues(candidate: SpecCandidate, field: string): string[] {
  const value = candidate.declared[field];
  return Array.isArray(value) ? value.map(String) : [];
}

function numberValues(candidate: SpecCandidate, field: string): number[] {
  const value = candidate.declared[field];
  return Array.isArray(value) ? value.map(Number) : [];
}

function anchorIncompatibilities(
  cpu: ValidatedAnchorCandidate,
  gpu: ValidatedAnchorCandidate,
  candidate: ValidatedComponentCandidate,
): string[] {
  const reasons: string[] = [];
  const cpuSocket = stringValue(cpu, "socket");
  const cpuMemoryTypes = Array.isArray(cpu.declared.memoryTypes)
    ? cpu.declared.memoryTypes.map(String)
    : [];
  switch (candidate.category) {
    case "motherboard":
      if (stringValue(candidate, "socket") !== cpuSocket) {
        reasons.push(`主板插槽 ${stringValue(candidate, "socket")} 与 CPU ${cpuSocket} 不一致`);
      }
      if (!cpuMemoryTypes.includes(stringValue(candidate, "memoryType"))) {
        reasons.push(`主板内存类型 ${stringValue(candidate, "memoryType")} 不在 CPU 支持列表内`);
      }
      break;
    case "memory":
      if (!cpuMemoryTypes.includes(stringValue(candidate, "memoryType"))) {
        reasons.push(`内存类型 ${stringValue(candidate, "memoryType")} 不在 CPU 支持列表内`);
      }
      break;
    case "storage":
      break;
    case "psu": {
      const requiredWatt = Math.ceil(
        ((numberValue(cpu, "tdpW") + numberValue(gpu, "tdpW")) * 13) / 10,
      );
      if (numberValue(candidate, "wattageW") < requiredWatt) {
        reasons.push(`电源额定功率低于估算需求 ${requiredWatt}W`);
      }
      const power = checkPciePower(
        stringValues(gpu, "powerConnectors"),
        stringValues(candidate, "connectors"),
      );
      if (power.status === "unknown") {
        reasons.push(power.reason ?? "显卡或电源供电接口无法识别");
      } else if (power.status === "insufficient") {
        reasons.push(power.reason ?? "电源 PCIe 供电不足");
      }
      break;
    }
    case "cooler":
      if (!stringValues(candidate, "supportedSockets").includes(cpuSocket)) {
        reasons.push(`散热器不支持 CPU 插槽 ${cpuSocket}`);
      }
      break;
    case "case":
      if (numberValue(gpu, "lengthMm") > numberValue(candidate, "maxGpuLengthMm")) {
        reasons.push(
          `显卡长度 ${numberValue(gpu, "lengthMm")}mm 超过机箱限长 ${numberValue(
            candidate,
            "maxGpuLengthMm",
          )}mm`,
        );
      }
      break;
  }
  return reasons;
}

export function checkCoreCompatibility(
  cpu: SpecCandidate,
  gpu: SpecCandidate,
  parts: {
    motherboard: SpecCandidate;
    memory: SpecCandidate;
    storage: SpecCandidate;
    psu: SpecCandidate;
    cooler: SpecCandidate;
    case: SpecCandidate;
  },
): string[] {
  const reasons: string[] = [];
  const cpuSocket = stringValue(cpu, "socket");
  const gpuLength = numberValue(gpu, "lengthMm");
  const gpuTdp = numberValue(gpu, "tdpW");
  const cpuTdp = numberValue(cpu, "tdpW");

  if (stringValue(parts.motherboard, "socket") !== cpuSocket) {
    reasons.push(
      `CPU 插槽 ${cpuSocket} 与主板插槽 ${stringValue(parts.motherboard, "socket")} 不一致`,
    );
  }
  const cpuMemoryTypes = Array.isArray(cpu.declared.memoryTypes)
    ? cpu.declared.memoryTypes.map(String)
    : [];
  const boardMemoryType = stringValue(parts.motherboard, "memoryType");
  if (!cpuMemoryTypes.includes(boardMemoryType)) {
    reasons.push(
      `主板内存类型 ${boardMemoryType} 不在 CPU 支持列表（${cpuMemoryTypes.join("、") || "未核实"}）`,
    );
  }
  if (stringValue(parts.memory, "memoryType") !== boardMemoryType) {
    reasons.push(
      `内存类型 ${stringValue(parts.memory, "memoryType")} 与主板 ${boardMemoryType} 不一致`,
    );
  }
  if (numberValue(parts.memory, "kitCount") > numberValue(parts.motherboard, "memorySlots")) {
    reasons.push("内存条数超过主板插槽数");
  }
  if (
    stringValue(parts.storage, "interface") === "NVMe" &&
    numberValue(parts.motherboard, "m2Slots") < 1
  ) {
    reasons.push("硬盘为 NVMe，但主板没有 M.2 插槽");
  }
  if (
    !stringValues(parts.case, "supportedFormFactors").includes(
      stringValue(parts.motherboard, "formFactor"),
    )
  ) {
    reasons.push("主板板型不在机箱支持列表内");
  }
  if (gpuLength > numberValue(parts.case, "maxGpuLengthMm")) {
    reasons.push(
      `显卡长度 ${gpuLength}mm 超过机箱限长 ${numberValue(parts.case, "maxGpuLengthMm")}mm`,
    );
  }
  if (!stringValues(parts.cooler, "supportedSockets").includes(cpuSocket)) {
    reasons.push(`散热器不支持 CPU 插槽 ${cpuSocket}`);
  }
  const coolerType = stringValue(parts.cooler, "type");
  if (
    coolerType === "air" &&
    numberValue(parts.cooler, "heightMm") > numberValue(parts.case, "maxCoolerHeightMm")
  ) {
    reasons.push("风冷高度超过机箱限高");
  }
  if (
    coolerType === "aio" &&
    !numberValues(parts.case, "radiatorSupport").includes(
      numberValue(parts.cooler, "radiatorSizeMm"),
    )
  ) {
    reasons.push("水冷冷排规格不在机箱支持列表内");
  }
  const requiredWatt = Math.ceil(((cpuTdp + gpuTdp) * 13) / 10);
  if (numberValue(parts.psu, "wattageW") < requiredWatt) {
    reasons.push(`电源额定功率低于估算需求 ${requiredWatt}W`);
  }
  const power = checkPciePower(
    stringValues(gpu, "powerConnectors"),
    stringValues(parts.psu, "connectors"),
  );
  if (power.status === "unknown") {
    reasons.push(power.reason ?? "显卡或电源供电接口无法识别");
  } else if (power.status === "insufficient") {
    reasons.push(power.reason ?? "电源 PCIe 供电不足");
  }
  return reasons;
}

function buildItem(candidate: ValidatedAnchorCandidate | ValidatedComponentCandidate): BuildItem {
  const displayText = candidate.rawText.includes(candidate.brand)
    ? candidate.rawText
    : `${candidate.brand} ${candidate.rawText}`;
  return {
    category: candidate.category as CoreCategory,
    quantity: 1,
    // 生成阶段不冒充已收录 SKU；保留 rawText，由 F3 重新匹配或使用 declared。
    partId: null,
    rawText: displayText,
    matchConfidence: "none",
    matchCandidates: [],
    priceCents: candidate.priceCents,
    priceRefs: [],
    ...(candidate.bundleId !== null ? { bundleId: candidate.bundleId } : {}),
    declared: candidate.declared as DeclaredSpecs,
  };
}

function makeBuild(
  candidates: Array<ValidatedAnchorCandidate | ValidatedComponentCandidate>,
  planningBudgetCents: number,
  now: string,
  index: number,
): Build {
  const total = sumCandidatePrices(candidates);
  return {
    id: `generated-f1-${index + 1}`,
    items: candidates.map(buildItem),
    knownTotalCents: total,
    totalIsComplete: true,
    budgetStatus: total > planningBudgetCents ? "over" : "feasible",
    origin: {
      kind: "generated",
      rawText: `F1 CPU/GPU 锚件组合 ${index + 1}`,
      label: "DSH 联网候选",
    },
    createdAt: now,
  };
}

function emptyCatalog() {
  return {
    version: "generated-candidates",
    updatedAt: "",
    parts: [] as Part[],
    byId: new Map<string, Part>(),
    byVariantKey: new Map<string, Part>(),
  };
}

function auditContext(
  requirement: Requirement,
  now: string,
  rules: Rule[] = derivedRules,
  platformTable: PlatformTable = { version: "none", platforms: {} },
  specObservations?: readonly SpecObservationInput[],
): ReportContext {
  return {
    requirement,
    platformTable,
    now,
    catalog: emptyCatalog(),
    rules,
    evidence: [],
    pricing: [],
    ...(specObservations === undefined
      ? {}
      : { specObservations: [...specObservations] }),
  };
}

type ValidatedPart = ValidatedAnchorCandidate | ValidatedComponentCandidate;

function partKey(part: ValidatedPart): string {
  return [
    part.category,
    part.rawText,
    part.model,
    String(part.priceCents),
    part.bundleId ?? "",
  ].join("\u0000");
}

function bundleCompletenessReasons(
  selected: readonly ValidatedPart[],
  allParts: readonly ValidatedPart[],
): string[] {
  const selectedKeys = new Set(selected.map(partKey));
  const reasons: string[] = [];
  const checked = new Set<string>();
  for (const part of selected) {
    if (part.bundleId === null || checked.has(part.bundleId)) continue;
    checked.add(part.bundleId);
    const members = allParts.filter((entry) => entry.bundleId === part.bundleId);
    const missing = members.filter((entry) => !selectedKeys.has(partKey(entry)));
    if (missing.length > 0) {
      const labels = missing.map((entry) => `${entry.category}「${entry.rawText}」`).join("、");
      reasons.push(`套装 ${part.bundleId} 缺少成员：${labels}`);
    }
  }
  return reasons;
}

export function composeBuildCandidates(
  requirement: Requirement,
  anchors: AnchorSelection,
  inputs: readonly ComponentCandidateInput[],
  now = "2026-10-21T12:00:00+08:00",
  options: {
    rules?: Rule[];
    platformTable?: PlatformTable;
    specObservations?: readonly SpecObservationInput[];
  } = {},
): BuildCompositionResult {
  const rejectedCandidates: RejectedComponentCandidate[] = [];
  const validated = inputs.flatMap((candidate) => {
    const accepted = validateComponentCandidate(
      candidate,
      anchors.allocation,
      rejectedCandidates,
      now,
    );
    return accepted === null ? [] : [accepted];
  });
  const planned = new Map(
    anchors.allocation.allocations.map((allocation) => [
      allocation.category,
      allocation.plannedCents,
    ]),
  );
  const candidatesByCategory = Object.fromEntries(
    COMPONENT_CATEGORIES.map((category) => [
      category,
      validated
        .filter((candidate) => candidate.category === category)
        .sort(
          (left, right) =>
            Math.abs(left.priceCents - (planned.get(category) ?? 0)) -
              Math.abs(right.priceCents - (planned.get(category) ?? 0)) ||
            right.priceCents - left.priceCents ||
            left.rawText.localeCompare(right.rawText),
        ),
    ]),
  ) as Record<ComponentCategory, ValidatedComponentCandidate[]>;

  const candidates: ComposedBuildCandidate[] = [];
  const rejectedCompositions: RejectedBuildComposition[] = [];
  const missingCategories = new Set<ComponentCategory>();
  let triedCompositions = 0;
  let truncated = false;
  const rejectedKeys = new Set(
    rejectedCandidates.map(
      (entry) => `${entry.candidate.category}:${entry.candidate.rawText}:${entry.reason}`,
    ),
  );
  const allValidatedParts: ValidatedPart[] = [
    ...anchors.candidates.cpu,
    ...anchors.candidates.gpu,
    ...validated,
  ];

  for (const anchor of anchors.combinations) {
    const lists = COMPONENT_CATEGORIES.map((category) => {
      const compatible = candidatesByCategory[category].filter((candidate) => {
        const reasons = anchorIncompatibilities(anchor.cpu, anchor.gpu, candidate);
        for (const reason of reasons) {
          const key = `${candidate.category}:${candidate.rawText}:${reason}`;
          if (!rejectedKeys.has(key)) {
            rejectedKeys.add(key);
            rejectedCandidates.push({ candidate, reason });
          }
        }
        return reasons.length === 0;
      });
      return compatible;
    });
    lists.forEach((list, index) => {
      if (list.length === 0) missingCategories.add(COMPONENT_CATEGORIES[index]);
    });
    if (lists.some((list) => list.length === 0)) continue;

    type BeamState = {
      selected: ValidatedComponentCandidate[];
      priceCents: number;
    };
    const anchorPriceCents = sumCandidatePrices([anchor.cpu, anchor.gpu]);
    let beam: BeamState[] = [{ selected: [], priceCents: 0 }];
    for (const [categoryIndex, list] of lists.entries()) {
      const expanded = beam.flatMap((state) =>
        list.map((candidate) => {
          const selected = [...state.selected, candidate];
          return {
            selected,
            priceCents:
              sumCandidatePrices([anchor.cpu, anchor.gpu, ...selected]) - anchorPriceCents,
          };
        }),
      );
      const plannedSoFar = COMPONENT_CATEGORIES.slice(0, categoryIndex + 1).reduce(
        (sum, plannedCategory) => sum + (planned.get(plannedCategory) ?? 0),
        0,
      );
      expanded.sort((left, right) => {
        const leftOver = left.priceCents > anchors.allocation.planningBudgetCents ? 1 : 0;
        const rightOver = right.priceCents > anchors.allocation.planningBudgetCents ? 1 : 0;
        return (
          leftOver - rightOver ||
          Math.abs(left.priceCents - plannedSoFar) - Math.abs(right.priceCents - plannedSoFar) ||
          right.priceCents - left.priceCents ||
          left.selected
            .map((candidate) => `${candidate.category}:${candidate.rawText}`)
            .join("|")
            .localeCompare(
              right.selected
                .map((candidate) => `${candidate.category}:${candidate.rawText}`)
                .join("|"),
            )
        );
      });
      if (expanded.length > BUILD_BEAM_WIDTH) truncated = true;
      beam = expanded.slice(0, BUILD_BEAM_WIDTH);
    }

    for (const state of beam) {
      triedCompositions += 1;
      const product = state.selected;
      const selected = {
        motherboard: product[0],
        memory: product[1],
        storage: product[2],
        psu: product[3],
        cooler: product[4],
        case: product[5],
      };
      const selectedParts: ValidatedPart[] = [anchor.cpu, anchor.gpu, ...product];
      const reasons = [
        ...checkCoreCompatibility(anchor.cpu, anchor.gpu, selected),
        ...bundleCompletenessReasons(selectedParts, allValidatedParts),
      ];
      if (reasons.length > 0) {
        rejectedCompositions.push({
          anchors: { cpu: anchor.cpu.rawText, gpu: anchor.gpu.rawText },
          selected: product.map((candidate) => ({
            category: candidate.category,
            rawText: candidate.rawText,
          })),
          reasons,
        });
        continue;
      }
      const build = makeBuild(
        selectedParts,
        anchors.allocation.planningBudgetCents,
        now,
        candidates.length,
      );
      const buildObservations = selectedParts.flatMap((part, buildIndex) =>
        part.originIndex === null || options.specObservations === undefined
          ? []
          : options.specObservations
              .filter((entry) => entry.itemIndex === part.originIndex)
              .map((entry) => ({ ...entry, itemIndex: buildIndex })),
      );
      const audit = auditBuild(
        build,
        auditContext(
          requirement,
          now,
          options.rules,
          options.platformTable,
          buildObservations.length > 0 ? buildObservations : undefined,
        ),
      );
      candidates.push({
        anchor,
        parts: selectedParts,
        build,
        audit,
        totalPriceCents: build.knownTotalCents,
      });
    }
  }

  return {
    candidates,
    rejectedCandidates,
    rejectedCompositions,
    missingCategories: [...missingCategories],
    triedCompositions,
    beamWidth: BUILD_BEAM_WIDTH,
    truncated,
    notes: [
      "已通过插槽、内存代际、板型、尺寸和供电硬剪；最终仍需 F3 复检与预算收敛。",
      `每组锚件使用宽度 ${BUILD_BEAM_WIDTH} 的确定性 beam search。`,
      ...(truncated ? [`候选状态超过 beam 宽度 ${BUILD_BEAM_WIDTH}，已确定性截断。`] : []),
    ],
  };
}
