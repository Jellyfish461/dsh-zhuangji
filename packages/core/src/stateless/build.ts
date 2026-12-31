import type {
  BudgetSummary,
  BuildRejectedCandidate,
  BuildRouteData,
  BuildRouteItemData,
  BuildToolOutput,
  Category,
  CoreCategory,
  DeclaredSpecs,
  ObservedOffer,
  PriceSummary,
  Requirement,
  StatelessGap,
  ToolConclusion,
  UnverifiedObservation,
} from "../model/index.ts";
import {
  analyzeGeneration,
  type ComponentCandidateInput,
  type GenerationAnalysis,
  type GenerationCandidateInput,
} from "../generate/index.ts";
import { RULES_VERSION } from "../rules/derived/index.ts";
import {
  DEFAULT_ASSUMPTIONS,
  DEFAULT_BASIS,
  auditCoverageGaps,
  computeBudget,
  dedupeGaps,
  incompleteObservationGaps,
  isCoreCategory,
  makeGap,
  missingPriceGaps,
  normalizeRequirementForTool,
  offerPriceProvenance,
  prepareStatelessCandidates,
  type PreparedBuild,
  type PreparedItem,
  type StatelessContextOptions,
} from "./internal.ts";
import { requirementInputIssues } from "./requirement.ts";

export interface BuildStatelessInput {
  requirement?: unknown;
  candidates?: unknown;
}

interface CandidateInfo {
  preparedIndex: number;
  category: CoreCategory;
  quantity: number;
  rawText: string;
  displayText: string;
  brand: string;
  model: string;
  specs: DeclaredSpecs;
  priceCents: number;
  bundleId: string | null;
  selectedOffer: ObservedOffer | null;
  priceSourceStatus: "complete" | "incomplete" | "callerOnly";
}

function candidateInfo(entry: PreparedItem): CandidateInfo | null {
  const item = entry.input;
  if (
    !isCoreCategory(item.category) ||
    item.brand === null ||
    item.model === null ||
    entry.effectivePriceCents === null
  ) {
    return null;
  }
  const displayText = item.rawText.includes(item.brand)
    ? item.rawText
    : `${item.brand} ${item.rawText}`;
  const provenance = offerPriceProvenance(
    entry.selectedPriceOffer,
    entry.effectivePriceCents,
    item.model,
  );
  return {
    preparedIndex: entry.index,
    category: item.category,
    quantity: item.quantity,
    rawText: item.rawText,
    displayText,
    brand: item.brand,
    model: item.model,
    specs: entry.resolvedSpecs,
    priceCents: entry.effectivePriceCents,
    bundleId: item.bundleId,
    selectedOffer: entry.selectedPriceOffer,
    priceSourceStatus: provenance.status,
  };
}

function generationCandidate(
  candidate: CandidateInfo,
): GenerationCandidateInput | ComponentCandidateInput {
  const offer = candidate.selectedOffer;
  const reference = {
    cents: candidate.priceCents,
    capturedAt: offer?.observedAt ?? null,
    sourceUrl: offer?.url ?? null,
    platform: offer?.platform ?? offer?.store ?? null,
    sourceKind: "observation" as const,
    sourceStatus: candidate.priceSourceStatus,
    sourceQuote: offer?.sourceQuote ?? null,
  };
  const base = {
    brand: candidate.brand,
    model: candidate.model,
    rawText: candidate.rawText,
    partId: null,
    priceCents: candidate.priceCents,
    declared: candidate.specs,
    bundleId: candidate.bundleId,
    originIndex: candidate.preparedIndex,
    reference,
  };
  if (candidate.category === "cpu" || candidate.category === "gpu") {
    return { ...base, category: candidate.category };
  }
  return {
    ...base,
    category: candidate.category as ComponentCandidateInput["category"],
  };
}

function findAndConsumeCandidate(
  candidates: readonly CandidateInfo[],
  used: Set<number>,
  buildItem: {
    category: Category;
    rawText: string;
    priceCents: number | null;
    bundleId?: string | null;
  },
): CandidateInfo | null {
  if (!isCoreCategory(buildItem.category)) return null;
  const bundleId = buildItem.bundleId ?? null;
  let index = candidates.findIndex(
    (candidate, candidateIndex) =>
      !used.has(candidateIndex) &&
      candidate.category === buildItem.category &&
      candidate.rawText === buildItem.rawText &&
      candidate.priceCents === buildItem.priceCents &&
      candidate.bundleId === bundleId,
  );
  if (index < 0) {
    index = candidates.findIndex(
      (candidate, candidateIndex) =>
        !used.has(candidateIndex) &&
        candidate.category === buildItem.category &&
        candidate.displayText === buildItem.rawText &&
        candidate.priceCents === buildItem.priceCents &&
        candidate.bundleId === bundleId,
    );
  }
  if (index < 0) {
    index = candidates.findIndex(
      (candidate, candidateIndex) =>
        !used.has(candidateIndex) &&
        candidate.category === buildItem.category &&
        candidate.priceCents === buildItem.priceCents &&
        candidate.bundleId === bundleId,
    );
  }
  if (index < 0) return null;
  used.add(index);
  return candidates[index]!;
}

function summarizeSelectedPrice(
  candidates: readonly CandidateInfo[],
): PriceSummary {
  const bundlePrices = new Map<string, number>();
  let knownTotalCents = 0;
  for (const candidate of candidates) {
    if (candidate.bundleId !== null) {
      bundlePrices.set(candidate.bundleId, candidate.priceCents);
    } else {
      knownTotalCents += candidate.priceCents * candidate.quantity;
    }
  }
  for (const price of bundlePrices.values()) knownTotalCents += price;
  return {
    knownTotalCents,
    totalIsComplete: true,
    missingPriceItemIndexes: [],
    bundleIds: [...bundlePrices.keys()].sort(),
  };
}

function routeBudgetStatus(
  status: BudgetSummary["budgetStatus"],
): BuildRouteData["budgetStatus"] {
  if (status === "feasible") return "within";
  if (status === "tight") return "stretch";
  if (status === "over") return "over";
  return "unknown";
}

function projectRoute(
  option: GenerationAnalysis["result"]["options"][number],
  candidates: readonly CandidateInfo[],
  prepared: PreparedBuild,
  requirement: Requirement,
  rawRequirement: unknown,
): { route: BuildRouteData | null; mappingReason: string | null } {
  const used = new Set<number>();
  const selected: CandidateInfo[] = [];
  const itemReason = new Map<Category, string>();
  for (const reason of option.reasons) itemReason.set(reason.category, reason.reason);

  const items: BuildRouteItemData[] = [];
  for (const [buildIndex, buildItem] of option.build.items.entries()) {
    const candidate = findAndConsumeCandidate(candidates, used, buildItem);
    if (candidate === null) {
      return {
        route: null,
        mappingReason:
          `生成项「${buildItem.rawText}」（${buildItem.category}）无法映射回原始候选，` +
          "未输出该路线。",
      };
    }
    selected.push(candidate);
    const violations = option.audit.projection.data.violations.filter((violation) =>
      violation.subjectItemIndexes.includes(buildIndex),
    );
    const gaps = option.audit.projection.evidence.gaps.filter(
      (gap) =>
        gap.kind !== "unmatchedPart" &&
        gap.affectedItemIndexes.includes(buildIndex),
    );
    const risks = [
      ...new Set([
        ...violations.map((violation) => violation.message),
        ...gaps.map((gap) => gap.description),
      ]),
    ];
    items.push({
      category: candidate.category,
      quantity: candidate.quantity,
      rawText: candidate.rawText,
      brand: candidate.brand,
      model: candidate.model,
      specs: candidate.specs,
      priceCents: candidate.priceCents,
      bundleId: candidate.bundleId,
      selectedOffer: candidate.selectedOffer,
      priceSourceStatus: candidate.priceSourceStatus,
      reason:
        itemReason.get(candidate.category) ??
        "通过确定性兼容性、预算和套装完整性检查。",
      risks,
    });
  }

  const price = summarizeSelectedPrice(selected);
  const budget = computeBudget(price, requirement, rawRequirement);
  const selectedPreparedIndexes = new Set(
    selected.map((candidate) => candidate.preparedIndex),
  );
  const unverified = prepared.unverified.filter((entry) =>
    selectedPreparedIndexes.has(entry.itemIndex),
  );
  const selectedGaps = prepared.gaps.filter((gap) =>
    gap.affectedItemIndexes.some((index) => selectedPreparedIndexes.has(index)),
  );
  const extraGaps: StatelessGap[] = [];
  if (price.knownTotalCents !== option.build.knownTotalCents) {
    extraGaps.push(
      makeGap(
        "bundleIssue",
        `路线 ${option.build.id} 的逐项合计 ${price.knownTotalCents} 分与生成器合计 ${option.build.knownTotalCents} 分不一致。`,
        "请核对同一 bundleId 的价格与成员关系后重新调用。",
      ),
    );
  }
  const gaps = dedupeGaps([
    ...selectedGaps,
    ...incompleteObservationGaps(unverified),
    ...auditCoverageGaps(option.audit.projection.evidence.gaps),
    ...extraGaps,
  ]);
  const violations = option.audit.projection.data.violations;
  const ruleRefs = [
    ...new Set(violations.map((violation) => violation.ruleId)),
  ];
  return {
    route: {
      routeId: option.build.id,
      tier: option.tier,
      items,
      totalCents: price.knownTotalCents,
      price,
      budget,
      budgetStatus: routeBudgetStatus(budget.budgetStatus),
      rulesVersion: RULES_VERSION,
      ruleRefs,
      gaps,
      unverified,
      violations,
    },
    mappingReason: null,
  };
}

function formatMoneyForConclusion(cents: number): string {
  return `${cents} 分（${(cents / 100).toFixed(2)} 元）`;
}

function buildConclusion(
  status: BuildToolOutput["status"],
  routes: readonly BuildRouteData[],
  gaps: readonly StatelessGap[],
  unverified: readonly UnverifiedObservation[],
  questions: readonly string[],
  inputIssueCount: number,
): ToolConclusion {
  const budget = routes[0]?.budget ?? null;
  if (status === "invalid") {
    return {
      verdict: "输入校验未通过，没有生成路线。",
      keyPoints: [`发现 ${inputIssueCount} 项输入错误。`],
      risks: ["未通过校验的数据不会被当作可用候选。"],
      nextActions: ["修正 inputErrors 中的字段、金额或套装关系后重新调用 zhuangji_build。"],
      budget: null,
    };
  }
  if (status === "needInput") {
    return {
      verdict: "还需要补充需求或候选信息，才能生成路线。",
      keyPoints: [...questions].slice(0, 6),
      risks: gaps.slice(0, 5).map((gap) => gap.description),
      nextActions: [...questions].slice(0, 6),
      budget: null,
    };
  }
  if (status === "infeasible") {
    const remediations = [
      ...new Set(
        gaps
          .map((gap) => gap.remediation)
          .filter((value): value is string => value !== null),
      ),
    ];
    return {
      verdict: "当前候选不足以生成价格与兼容性都可用的路线。",
      keyPoints: gaps.slice(0, 5).map((gap) => gap.description),
      risks: gaps.slice(0, 5).map((gap) => gap.description),
      nextActions:
        remediations.length > 0
          ? remediations.slice(0, 4)
          : ["补充预算、用途、兼容候选与来源信息后重新调用。"],
      budget,
    };
  }
  const keyPoints = routes
    .map(
      (route) =>
        `${route.routeId}（${route.tier}）：合计 ${formatMoneyForConclusion(route.totalCents)}，预算状态 ${route.budgetStatus}。`,
    )
    .slice(0, 3);
  if (unverified.length > 0) {
    keyPoints.push(`有 ${unverified.length} 项价格或规格来源未完整核实。`);
  }
  const nextActions: string[] = [];
  if (gaps.length > 0 || unverified.length > 0) {
    nextActions.push("展示路线、风险与未核实项；必要时用宿主工具补查后再次调用。");
  }
  nextActions.push("等待用户反馈或选择方向后再继续调整，不自动下单或支付。");
  return {
    verdict: `已确定性生成 ${routes.length} 条可调整路线；价格与库存仍需购买前复核。`,
    keyPoints,
    risks: gaps.slice(0, 5).map((gap) => gap.description),
    nextActions,
    budget,
  };
}

function collectRejectedCandidates(
  analysis: GenerationAnalysis | null,
  initial: readonly BuildRejectedCandidate[],
): BuildRejectedCandidate[] {
  const rejected: BuildRejectedCandidate[] = [...initial];
  if (analysis !== null) {
    for (const entry of analysis.anchors.rejected) {
      rejected.push({
        category: entry.candidate.category,
        rawText: entry.candidate.rawText ?? null,
        reason: entry.reason,
      });
    }
    if (analysis.composition !== null) {
      for (const entry of analysis.composition.rejectedCandidates) {
        rejected.push({
          category: entry.candidate.category,
          rawText: entry.candidate.rawText ?? null,
          reason: entry.reason,
        });
      }
      for (const category of analysis.composition.missingCategories) {
        rejected.push({
          category,
          rawText: null,
          reason: `未提供可用的 ${category} 候选，无法生成完整整机路线。`,
        });
      }
      for (const entry of analysis.composition.rejectedCompositions) {
        const selected = entry.selected
          .map((part) => `${part.category}「${part.rawText}」`)
          .join("、");
        rejected.push({
          category: null,
          rawText: `CPU「${entry.anchors.cpu}」+ GPU「${entry.anchors.gpu}」${
            selected === "" ? "" : ` + ${selected}`
          }`,
          reason: entry.reasons.join("；"),
        });
      }
    }
    if (analysis.convergence !== null) {
      for (const entry of analysis.convergence.rejectedOverBudget) {
        rejected.push({
          category: null,
          rawText: `路线 ${entry.buildId}`,
          reason:
            `观察价合计 ${entry.totalPriceCents} 分，超过计划预算 ` +
            `${analysis.convergence.planningBudgetCents} 分（超出 ${entry.overBudgetCents} 分）。`,
        });
      }
    }
  }
  const seen = new Set<string>();
  return rejected.filter((entry) => {
    const key = `${entry.category ?? ""}|${entry.rawText ?? ""}|${entry.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildStatelessRoutes(
  input: BuildStatelessInput,
  options: StatelessContextOptions,
): BuildToolOutput {
  const inputErrors = requirementInputIssues(input.requirement);
  const normalizedRequirement = normalizeRequirementForTool(input.requirement);
  const rawCandidateValue = input.candidates;
  let candidatesProvided = false;
  let candidatesEmpty = false;
  let prepared: PreparedBuild | null = null;

  if (
    rawCandidateValue === undefined ||
    rawCandidateValue === null
  ) {
    candidatesEmpty = true;
  } else if (!Array.isArray(rawCandidateValue)) {
    inputErrors.push({
      path: "candidates",
      code: "type",
      message: "candidates 必须是数组。",
    });
  } else if (rawCandidateValue.length === 0) {
    candidatesEmpty = true;
  } else {
    candidatesProvided = true;
    prepared = prepareStatelessCandidates(rawCandidateValue, "candidates", {
      chooseLowestOffer: true,
    });
    inputErrors.push(...prepared.issues);
  }

  const validInput = inputErrors.length === 0;
  const requirement = normalizedRequirement.requirement;
  const questions = [...normalizedRequirement.requirementQuestions];
  if (candidatesEmpty) {
    questions.push(
      "请提供至少一组 CPU、显卡及其余核心配件的候选（品牌、型号、关键规格和 ObservedOffer）。",
    );
  }

  if (!validInput || requirement === null || prepared === null || !candidatesProvided) {
    const status: BuildToolOutput["status"] =
      !validInput
        ? "invalid"
        : "needInput";
    const gaps = dedupeGaps([
      ...(prepared === null ? [] : prepared.gaps),
      ...(prepared === null ? [] : missingPriceGaps(prepared)),
      ...(prepared === null
        ? []
        : incompleteObservationGaps(prepared.unverified)),
      ...(status === "needInput"
        ? [
            makeGap(
              "insufficientEvidence",
              "生成路线所需的预算、用途、目标分辨率或候选信息尚未完整提供。",
              "请按 questions 补齐信息后重新调用 zhuangji_build。",
            ),
          ]
        : []),
    ]);
    return {
      ok: status !== "invalid",
      status,
      conclusion: buildConclusion(
        status,
        [],
        gaps,
        prepared?.unverified ?? [],
        questions,
        inputErrors.length,
      ),
      data: {
        requirement,
        routes: [],
        minimumBudgetCents: null,
        rejectedCandidates: [],
        questions: [...new Set(questions)],
      },
      evidence: {
        contractVersion: "3.0.0",
        generatedAt: options.now,
        rulesVersion: RULES_VERSION,
        ruleRefs: [],
        gaps,
        unverified: prepared?.unverified ?? [],
        inputIssues: inputErrors,
        assumptions: [
          ...DEFAULT_ASSUMPTIONS,
          ...normalizedRequirement.requirementAssumptions,
        ],
        basis: [
          ...DEFAULT_BASIS,
          "F1 只接收调用方候选，不自行抓取网页或保存隐藏工作流。",
        ],
      },
      gaps,
      inputErrors,
    };
  }

  const initialRejected: BuildRejectedCandidate[] = [];
  const invalidReasons = new Map<number, string>();
  for (const entry of prepared.items) {
    const item = entry.input;
    if (!isCoreCategory(item.category)) {
      invalidReasons.set(
        entry.index,
        `F1 只接受八大件核心品类，收到 ${item.category}；外围件请使用 zhuangji_audit。`,
      );
      continue;
    }
    if (item.quantity !== 1) {
      invalidReasons.set(
        entry.index,
        "F1 候选的 quantity 必须为 1；多条内存等套装请作为单件候选并用 specs 表达。",
      );
      continue;
    }
    if (item.brand === null) {
      invalidReasons.set(entry.index, "候选缺少品牌 brand，不能猜测或补全。");
      continue;
    }
    if (item.model === null) {
      invalidReasons.set(entry.index, "候选缺少型号 model，不能猜测或补全。");
      continue;
    }
    if (entry.effectivePriceCents === null) {
      invalidReasons.set(
        entry.index,
        "候选缺少可用价格（priceCents 或未被排除的 ObservedOffer.priceCents）。",
      );
    }
  }

  const bundleMembers = new Map<string, number[]>();
  for (const entry of prepared.items) {
    if (entry.input.bundleId === null) continue;
    const list = bundleMembers.get(entry.input.bundleId) ?? [];
    list.push(entry.index);
    bundleMembers.set(entry.input.bundleId, list);
  }
  for (const [bundleId, indexes] of bundleMembers) {
    const invalidMember = indexes.find((index) => invalidReasons.has(index));
    if (invalidMember === undefined) continue;
    for (const index of indexes) {
      if (!invalidReasons.has(index)) {
        invalidReasons.set(
          index,
          `套装 ${bundleId} 包含不可用成员，无法生成完整套装路线；请补齐该成员或拆开候选。`,
        );
      }
    }
  }

  const extraGaps: StatelessGap[] = [];
  for (const entry of prepared.items) {
    const reason = invalidReasons.get(entry.index);
    if (reason === undefined) continue;
    initialRejected.push({
      category: entry.input.category,
      rawText: entry.input.rawText || null,
      reason,
    });
    extraGaps.push(
      makeGap(
        "invalidCandidate",
        `第 ${entry.index + 1} 个候选「${entry.input.rawText}」：${reason}`,
        "修正或替换该候选后重新调用 zhuangji_build。",
        [entry.index],
      ),
    );
  }

  const usable = prepared.items
    .filter((entry) => !invalidReasons.has(entry.index))
    .map(candidateInfo)
    .filter((candidate): candidate is CandidateInfo => candidate !== null);
  const cpuGpuCandidates: GenerationCandidateInput[] = [];
  const componentCandidates: ComponentCandidateInput[] = [];
  for (const candidate of usable) {
    const generated = generationCandidate(candidate);
    if (candidate.category === "cpu" || candidate.category === "gpu") {
      cpuGpuCandidates.push(generated as GenerationCandidateInput);
    } else {
      componentCandidates.push(generated as ComponentCandidateInput);
    }
  }

  const analysis = analyzeGeneration({
    requirement,
    cpuGpuCandidates,
    componentCandidates,
    now: options.now,
    ...(options.rules === undefined ? {} : { rules: options.rules }),
    ...(options.platformTable === undefined
      ? {}
      : { platformTable: options.platformTable }),
    specObservations: prepared.observations,
  });

  const routes: BuildRouteData[] = [];
  const routeGaps: StatelessGap[] = [];
  for (const option of analysis.result.options) {
    const projected = projectRoute(
      option,
      usable,
      prepared,
      requirement,
      input.requirement,
    );
    if (projected.route !== null) routes.push(projected.route);
    if (projected.mappingReason !== null) {
      routeGaps.push(
        makeGap(
          "invalidCandidate",
          projected.mappingReason,
          "请核对候选与生成结果后重试。",
        ),
      );
    }
  }

  const gaps = dedupeGaps([
    ...prepared.gaps,
    ...missingPriceGaps(prepared),
    ...incompleteObservationGaps(prepared.unverified),
    ...extraGaps,
    ...auditCoverageGaps(analysis.result.gaps),
    ...routeGaps,
  ]);
  const status: BuildToolOutput["status"] =
    analysis.result.status === "needInput"
      ? "needInput"
      : routes.length > 0
        ? "ok"
        : "infeasible";
  const rejectedCandidates = collectRejectedCandidates(analysis, initialRejected);
  const ruleRefs = [...new Set(routes.flatMap((route) => route.ruleRefs))];

  return {
    ok: true,
    status,
    conclusion: buildConclusion(
      status,
      routes,
      gaps,
      prepared.unverified,
      questions,
      inputErrors.length,
    ),
    data: {
      requirement,
      routes,
      minimumBudgetCents: analysis.result.minimumBudgetCents,
      rejectedCandidates,
      questions: [...new Set(questions)],
    },
    evidence: {
      contractVersion: "3.0.0",
      generatedAt: options.now,
      rulesVersion: RULES_VERSION,
      ruleRefs,
      gaps,
      unverified: prepared.unverified,
      inputIssues: inputErrors,
      assumptions: [
        ...DEFAULT_ASSUMPTIONS,
        ...normalizedRequirement.requirementAssumptions,
        "F1 路线排序由确定性预算收敛与兼容性剪枝完成，不代表跑分或品牌排名。",
      ],
      basis: [
        ...DEFAULT_BASIS,
        "候选价格按未被排除的观察中最低价确定性选取；同一 bundleId 只计一次。",
        "F1 不自行抓取页面，也不保存隐藏会话状态。",
      ],
    },
    gaps,
    inputErrors,
  };
}
