/**
 * zhuangji_build 工具（F1-11）。
 *
 * DSH 先通过 web_search/web_fetch 获得 CPU/GPU 与其余件候选；本工具只把结构化候选
 * 交给 core，由 core 完成预算、锚件、硬剪、beam、预算收敛和 1–3 档输出。
 */

import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  analyzeGeneration,
  buildContentHash,
  createGenerationSearchPlan,
  createEstimateDraft,
  formatCny,
  normalizeRequirement,
  type GenerationAnalysis,
  type EstimateDraftAnalysis,
  type MarketEstimateCandidateInput,
  type ConfirmedQuoteInput,
  type GenerationDraft,
  type GenerationCandidateInput,
  type ComponentCandidateInput,
  type GeneratedOption,
  type GenerationResult,
  type GenerationSearchPlan,
  type Requirement,
  type ComposedBuildCandidate,
  type Build,
} from "core";

import { PLUGIN_VERSION } from "../version.ts";
import {
  bindGeneratedBuilds,
  beginF1Workflow,
  readF1Workflow,
  requirementFingerprint,
  sessionIdOf,
  type F1WorkflowRecord,
  type GeneratedBuildBinding,
  type ToolExecutionLike,
} from "../workflows.ts";
import {
  clearHardStop,
  consumePriceReceipts,
  issueGenerationReceipt,
  readHardStop,
  readPriceReceipt,
  resolveCandidateSpecs,
  writeHardStop,
  type PriceReceiptRecord,
} from "../receipts.ts";

interface NormalizationLayer {
  status: "ready" | "needInput";
  questions: string[];
  issues: string[];
  assumptions: string[];
}

interface BuildValue {
  normalization: NormalizationLayer;
  result: GenerationResult | null;
  analysis: GenerationAnalysis | null;
  searchPlan: GenerationSearchPlan | null;
  estimateAnalysis: EstimateDraftAnalysis | null;
  f1Workflow?: { workflowId: string; expiresAt: string; status: string } | null;
  rejected?: boolean;
  reason?: string;
  receiptIssues?: Array<{ receiptId: string; reason: string }>;
  hardStop?: { reason: string } | null;
}

function renderOption(
  option: GeneratedOption,
  index: number,
  composed: ComposedBuildCandidate | undefined,
): string[] {
  const lines = [
    `${index + 1}. ${option.tier} · ${formatCny(option.build.knownTotalCents)} · ${option.build.id}`,
  ];
  for (const item of option.build.items) {
    const priceRef = item.priceRefs[0];
    const part = composed?.parts.find((candidate) => candidate.category === item.category);
    lines.push(
      `   - [${item.category}] ${item.rawText}：${
        item.priceCents === null ? "价格未获取" : formatCny(item.priceCents)
      }${priceRef ? ` · 来源 ${priceRef.sourceId} · 采集 ${priceRef.observedAt}` : ""}`,
    );
    if (part) {
      lines.push(
        `     品牌型号：${part.brand} ${part.model} · 商品页：${part.offer.sourceUrl} · 引用：${part.offer.sourceQuote}`,
      );
    }
  }
  for (const reason of option.reasons) lines.push(`   · ${reason.category}：${reason.reason}`);
  return lines;
}

function renderSearchPlan(plan: GenerationSearchPlan): string[] {
  const lines = [
    "【结论】",
    plan.status === "ready"
      ? "尚未搜索实时商品候选。先按下面的平台顺序和预算区间搜索，全部 8 个品类齐备后再生成，不能直接写泛化配置单。"
      : `当前预算低于粗略最低规划预算 ${formatCny(plan.minimumPlanningBudgetCents)}，先不要搜索后硬凑超预算方案。`,
    "",
    "【数据】搜索平台顺序",
    plan.platforms
      .map((platform) => `${platform.label}（${platform.role === "direct" ? "直接成交价" : "仅线索"}）`)
      .join(" → "),
    `价格时效：采集时间必须在 ${plan.priceMaxAgeHours} 小时内。`,
    "",
    "第一轮：CPU / GPU 锚件",
  ];
  for (const task of plan.anchorTasks) {
    lines.push(
      `  - [${task.category}] 计划 ${formatCny(task.plannedCents)}（${formatCny(
        task.minCents,
      )}–${formatCny(task.maxCents)}）：${task.query}`,
    );
  }
  if (plan.status === "infeasible") {
    for (const rule of plan.rules) lines.push(`  - ${rule}`);
    lines.push("", `【生成版本】${PLUGIN_VERSION}`);
    return lines;
  }
  lines.push("", "第二轮：围绕锚件搜索其余六类");
  for (const task of plan.componentTasks) {
    lines.push(
      `  - [${task.category}] 计划 ${formatCny(task.plannedCents)}（${formatCny(
        task.minCents,
      )}–${formatCny(task.maxCents)}）：${task.query}`,
    );
  }
  lines.push("", "【依据】候选必填字段");
  for (const field of plan.candidateFields) lines.push(`  - ${field}`);
  for (const rule of plan.rules) lines.push(`  - 规则：${rule}`);
  lines.push("", `【生成版本】${PLUGIN_VERSION}`);
  return lines;
}

const CATEGORY_LABEL: Record<string, string> = {
  cpu: "CPU",
  motherboard: "主板",
  gpu: "显卡",
  memory: "内存",
  storage: "硬盘",
  psu: "电源",
  cooler: "散热器",
  case: "机箱",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compact(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function userConfirmedQuotes(input: unknown, now: string): ConfirmedQuoteInput[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const offer = isRecord(raw.offer)
      ? {
          ...raw.offer,
          userConfirmed: true,
          ...(typeof raw.offer.observedAt === "string" && raw.offer.observedAt.trim() !== ""
            ? {}
            : { observedAt: now }),
        }
      : raw.offer;
    return [{ ...raw, offer } as unknown as ConfirmedQuoteInput];
  });
}

interface ResolvedInputs {
  candidates: unknown[];
  receiptIds: string[];
  issues: Array<{ receiptId: string; reason: string }>;
}

/**
 * estimateCandidates 只信 receiptId：品牌、型号、价格区间、页面标题/日期/引用
 * 全部来自 zhuangji_verify_price 签发的回执；模型自报的对应字段一律忽略。
 */
async function resolveEstimateInputs(
  dataRoot: string,
  input: unknown,
  now: string,
): Promise<ResolvedInputs> {
  const issues: ResolvedInputs["issues"] = [];
  if (!Array.isArray(input)) return { candidates: [], receiptIds: [], issues };
  const groups = new Map<
    string,
    { receipt: PriceReceiptRecord; entries: Array<Record<string, unknown>> }
  >();
  for (const raw of input) {
    if (!isRecord(raw) || typeof raw.receiptId !== "string" || raw.receiptId.trim() === "") {
      issues.push({ receiptId: "(missing)", reason: "估算候选缺少 price receiptId" });
      continue;
    }
    const receiptId = raw.receiptId.trim();
    let group = groups.get(receiptId);
    if (!group) {
      const loaded = await readPriceReceipt(dataRoot, receiptId, now);
      if (!loaded.receipt) {
        issues.push({ receiptId, reason: loaded.reason ?? "价格回执无效" });
        continue;
      }
      group = { receipt: loaded.receipt, entries: [] };
      groups.set(receiptId, group);
    }
    group.entries.push(raw);
  }

  const candidates: unknown[] = [];
  const receiptIds: string[] = [];
  for (const [receiptId, group] of groups) {
    const receipt = group.receipt;
    if (receipt.kind !== "estimate") {
      issues.push({ receiptId, reason: "该回执不是 estimate 类型，不能用于行情估算" });
      continue;
    }
    if (
      receipt.estimatedMinCents === null ||
      receipt.estimatedMaxCents === null ||
      receipt.estimatedMinCents <= 0 ||
      receipt.estimatedMinCents > receipt.estimatedMaxCents
    ) {
      issues.push({ receiptId, reason: "价格回执缺少有效估算区间" });
      continue;
    }
    let complete = true;
    for (const member of receipt.members) {
      const entry =
        receipt.members.length === 1
          ? group.entries[0]
          : group.entries.find((candidate) => candidate.category === member.category);
      if (!entry) {
        issues.push({
          receiptId,
          reason: `套装回执缺少 ${member.category} 的 declared 规格输入`,
        });
        complete = false;
        continue;
      }
      const rawText =
        typeof entry.rawText === "string" && entry.rawText.trim() !== ""
          ? entry.rawText
          : `${member.brand} ${member.model}`;
      const specs = await resolveCandidateSpecs(
        dataRoot,
        Array.isArray(entry.specReceiptIds)
          ? entry.specReceiptIds.filter(
              (value): value is string => typeof value === "string",
            )
          : undefined,
        {
          category: member.category,
          brand: member.brand,
          model: member.model,
          rawText,
        },
        now,
      );
      if (specs.issues.length > 0 || Object.keys(specs.declared).length === 0) {
        issues.push({
          receiptId,
          reason:
            specs.issues.join("；") ||
            `${member.category} 候选没有可用规格回执字段，不能参与生成`,
        });
        complete = false;
        continue;
      }
      candidates.push({
        category: member.category,
        bundleId: receipt.bundleId,
        brand: member.brand,
        model: member.model,
        rawText,
        estimatedMinCents: receipt.estimatedMinCents,
        estimatedMaxCents: receipt.estimatedMaxCents,
        declared: specs.declared,
        sourceUrl: receipt.sourceUrl,
        sourceTitle: receipt.sourceTitle,
        sourceQuote: receipt.sourceQuote,
        publishedAt: receipt.publishedAt,
        fetchedAt: receipt.fetchedAt,
      } satisfies MarketEstimateCandidateInput);
    }
    if (complete) receiptIds.push(receiptId);
  }
  return { candidates, receiptIds, issues };
}

/**
 * 直接生成路径的每个候选也必须绑定 product 回执；价格/来源/标题/引用从回执读取。
 */
async function resolveDirectInputs(
  dataRoot: string,
  input: unknown,
  now: string,
  kind: "cpuGpu" | "component",
): Promise<ResolvedInputs> {
  const issues: ResolvedInputs["issues"] = [];
  if (!Array.isArray(input)) return { candidates: [], receiptIds: [], issues };
  const candidates: unknown[] = [];
  const receiptIds: string[] = [];
  for (const raw of input) {
    if (!isRecord(raw)) {
      issues.push({ receiptId: "(missing)", reason: `${kind} 候选不是对象` });
      continue;
    }
    const offer = isRecord(raw.offer) ? raw.offer : null;
    const receiptId =
      offer && typeof offer.receiptId === "string" ? offer.receiptId.trim() : "";
    if (receiptId === "") {
      issues.push({
        receiptId: "(missing)",
        reason: `${kind} 候选 ${String(raw.model ?? raw.rawText ?? "")} 缺少 product price receiptId`,
      });
      continue;
    }
    const loaded = await readPriceReceipt(dataRoot, receiptId, now);
    if (!loaded.receipt) {
      issues.push({ receiptId, reason: loaded.reason ?? "价格回执无效" });
      continue;
    }
    const receipt = loaded.receipt;
    if (receipt.kind !== "product" || receipt.platform === null || receipt.priceCents === null) {
      issues.push({ receiptId, reason: "该回执不是有效的 product 商品页价格回执" });
      continue;
    }
    if (
      typeof raw.category !== "string" ||
      !receipt.members.some((member) => member.category === raw.category)
    ) {
      issues.push({ receiptId, reason: "回执品类与候选品类不一致" });
      continue;
    }
    const member = receipt.members.find((entry) => entry.category === raw.category)!;
    if (typeof raw.rawText !== "string" || raw.rawText.trim() === "") {
      issues.push({ receiptId, reason: `${kind} 候选缺少 rawText，无法绑定规格回执` });
      continue;
    }
    if (
      typeof raw.brand !== "string" ||
      typeof raw.model !== "string" ||
      compact(raw.brand) !== compact(member.brand) ||
      compact(raw.model) !== compact(member.model)
    ) {
      issues.push({ receiptId, reason: "候选品牌型号与回执页面型号不一致" });
      continue;
    }
    const specs = await resolveCandidateSpecs(
      dataRoot,
      Array.isArray(raw.specReceiptIds)
        ? raw.specReceiptIds.filter(
            (value): value is string => typeof value === "string",
          )
        : undefined,
      {
        category: member.category,
        brand: member.brand,
        model: member.model,
        rawText: raw.rawText,
      },
      now,
    );
    if (specs.issues.length > 0 || Object.keys(specs.declared).length === 0) {
      issues.push({
        receiptId,
        reason:
          specs.issues.join("；") ||
          `${member.category} 候选没有可用规格回执字段，不能参与生成`,
      });
      continue;
    }
    if (
      typeof raw.priceCents !== "number" ||
      !Number.isInteger(raw.priceCents) ||
      raw.priceCents !== receipt.priceCents
    ) {
      issues.push({ receiptId, reason: "候选价格与回执页面价格不一致" });
      continue;
    }
    candidates.push({
      ...raw,
      declared: specs.declared,
      offer: {
        sourceId: `receipt:${receiptId}`,
        sourceUrl: receipt.sourceUrl,
        sourceQuote: receipt.sourceQuote,
        sourceTitle: receipt.sourceTitle,
        authority: "S2-curated",
        priceGrade: "E1",
        platform: receipt.platform,
        observedAt: receipt.fetchedAt,
        sourceKind: "tool",
        contentHash: receipt.contentHash,
      },
    });
    receiptIds.push(receiptId);
  }
  return { candidates, receiptIds, issues };
}

async function attachGenerationReceipts(
  dataRoot: string,
  builds: Array<Build | null | undefined>,
  now: string,
): Promise<void> {
  const seen = new Set<Build>();
  for (const build of builds) {
    if (!build || seen.has(build)) continue;
    seen.add(build);
    build.generationReceipt = await issueGenerationReceipt(dataRoot, build, now);
  }
}

function generatedBindings(
  builds: Array<Build | null | undefined>,
): GeneratedBuildBinding[] {
  const seen = new Set<string>();
  const bindings: GeneratedBuildBinding[] = [];
  for (const build of builds) {
    if (!build || seen.has(build.id)) continue;
    seen.add(build.id);
    bindings.push({ id: build.id, contentHash: buildContentHash(build), snapshot: build });
  }
  return bindings;
}

function explainDeclared(declared: Record<string, unknown> | undefined): string {
  if (!declared) return "关键规格未获取";
  const fields = [
    ["socket", "插槽"],
    ["cores", "核心"],
    ["threads", "线程"],
    ["tdpW", "功耗"],
    ["vramGb", "显存"],
    ["lengthMm", "长度"],
    ["memoryType", "内存"],
    ["totalCapacityGb", "容量"],
    ["kitCount", "条数"],
    ["capacityGb", "容量"],
    ["wattageW", "额定功率"],
    ["type", "类型"],
    ["maxGpuLengthMm", "显卡限长"],
  ] as const;
  return fields
    .filter(([field]) => declared[field] !== undefined && declared[field] !== null)
    .map(([field, label]) => `${label} ${String(declared[field])}`)
    .join(" · ");
}

function renderEstimateDraft(
  analysis: EstimateDraftAnalysis,
  receiptIssues: Array<{ receiptId: string; reason: string }> = [],
  hardStop: string | null = null,
): string {
  if (!analysis.draft) {
    const lines = [
      "【结论】",
      hardStop
        ? `硬停止：${hardStop}`
        : "未能生成完整估算草案；本轮不允许改走手工拼装路径。",
    ];
    for (const gap of analysis.gaps) lines.push(`  - ${gap.description}`);
    for (const rejected of analysis.rejectedEstimates) {
      lines.push(`  - ${rejected.candidate.brand} ${rejected.candidate.model}：${rejected.reason}`);
    }
    for (const issue of receiptIssues) {
      lines.push(`  - 回执 ${issue.receiptId}：${issue.reason}`);
    }
    return lines.join("\n");
  }
  const draft: GenerationDraft = analysis.draft;
  const confirmedByCategory = new Map(
    analysis.confirmedQuotes.map((quote) => [quote.category, quote]),
  );
  const lines = ["【结论】"];
  if (draft.status === "estimated") {
    lines.push("已生成八件行情估算草案；当前没有任何被当作成交价的报价。");
    lines.push("【最终性】不可称为最终完整配置单；必须完成八件逐件确认并进入 ready。");
  } else if (draft.status === "collectingQuotes") {
    lines.push(
      `已确认 ${draft.confirmedCategories.length}/8 件，先只把已确认报价计入总价。`,
    );
    lines.push("【最终性】尚未 ready，只能展示待确认草案，不能称为定稿。");
  } else {
    lines.push("八大件均已确认平台报价，可以进入最终 F3 复检。");
    lines.push("【最终性】本结果已达到 ready；未经过 F3 复检前仍不能声称已确认无硬伤。");
  }
  lines.push("", "【路线】");
  for (const option of draft.options) {
    const marker = option.id === draft.selectedOptionId ? "当前选择" : "备选";
    const budgetLabel =
      option.budgetStatus === "within"
        ? "估算上界不超预算"
        : option.budgetStatus === "stretch"
          ? "下限可进预算，上限有超支风险"
          : "估算超预算";
    lines.push(
      `  - ${marker} · ${option.label} · ${formatCny(option.estimatedMinCents)}–${formatCny(
        option.estimatedMaxCents,
      )} · ${budgetLabel} · ${option.id}`,
    );
    for (const anchorCategory of ["gpu", "cpu"] as const) {
      const anchor = option.estimates.find((estimate) =>
        estimate.includedCategories.includes(anchorCategory),
      );
      if (anchor) {
        lines.push(
          `    ${CATEGORY_LABEL[anchorCategory]}：${anchor.brand} ${anchor.model} · ` +
            `${formatCny(anchor.estimatedMinCents)}–${formatCny(anchor.estimatedMaxCents)}`,
        );
      }
    }
  }
  if (draft.nextConfirmCategory !== null) {
    const next = draft.estimates.find((estimate) =>
      estimate.includedCategories.includes(draft.nextConfirmCategory!),
    );
    lines.push(
      `下一项请确认：${
        next?.includedCategories
          .map((category) => CATEGORY_LABEL[category] ?? category)
          .join(" + ") ?? CATEGORY_LABEL[draft.nextConfirmCategory]
      } — ${next?.brand ?? ""} ${next?.model ?? ""}`,
    );
    lines.push("请提供该型号在京东/淘宝/天猫/拼多多/抖音商城的商品链接和页面当前价。");
    if (next?.bundleId) {
      lines.push(`这是套装总价，请一次确认整套，并在确认数据中带 bundleId=${next.bundleId}。`);
    }
  }

  lines.push("", "【数据】");
  for (const item of draft.build.items) {
    const estimate = draft.estimates.find((entry) =>
      entry.includedCategories.includes(item.category),
    );
    const confirmed =
      confirmedByCategory.get(item.category as ConfirmedQuoteInput["category"]) ??
      analysis.confirmedQuotes.find(
        (quote) => quote.bundleId !== null && quote.bundleId === estimate?.bundleId,
      );
    const label = CATEGORY_LABEL[item.category] ?? item.category;
    if (confirmed) {
      const sourceLabel =
        confirmed.offer.sourceKind === "user" ? "用户确认/用户提供" : "页面已核实";
      lines.push(
        `  - [${label}] ${item.rawText}：${
          confirmed.bundleId ? "套装已确认总价" : sourceLabel
        } ${formatCny(confirmed.priceCents)} · ` +
          `${confirmed.offer.platform} · ${confirmed.offer.sourceUrl}`,
      );
    } else {
      lines.push(
        `  - [${label}] ${item.rawText}：${
          estimate?.bundleId ? "套装待确认" : "待确认"
        } · 行情估算 ${formatCny(
          estimate?.estimatedMinCents ?? 0,
        )}–${formatCny(estimate?.estimatedMaxCents ?? 0)}`,
      );
    }
    lines.push(`     ${explainDeclared(item.declared)}`);
    if (estimate) {
      lines.push(
        `     行情依据：${estimate.sourceTitle}（${estimate.publishedAt.slice(0, 10)}） ${estimate.sourceUrl}`,
      );
      lines.push(`     逐字引用：${estimate.sourceQuote}`);
    }
  }

  lines.push("", "【依据】");
  lines.push(
    `估算合计：${formatCny(analysis.estimatedTotalMinCents ?? 0)}–${formatCny(
      analysis.estimatedTotalMaxCents ?? 0,
    )}`,
  );
  if ((analysis.estimatedTotalMaxCents ?? 0) > analysis.allocation.planningBudgetCents) {
    lines.push("注意：估算上限已经超过整机预算，确认报价时需要替换或降低部分配件。");
  }
  lines.push(`已确认合计：${formatCny(draft.build.knownTotalCents)}`);
  lines.push(`待确认：${draft.pendingCategories.length} 件`);
  for (const rejected of analysis.rejectedQuotes) {
    lines.push(`  - 未采纳确认价 ${rejected.quote.brand} ${rejected.quote.model}：${rejected.reason}`);
  }
  for (const issue of receiptIssues) {
    lines.push(`  - 未采纳回执 ${issue.receiptId}：${issue.reason}`);
  }
  for (const gap of analysis.gaps) lines.push(`  - [${gap.kind}] ${gap.description}`);
  lines.push("", `【生成版本】${PLUGIN_VERSION}`);
  return lines.join("\n");
}

function renderBuildValue(value: unknown): string {
  const data = value as BuildValue | null;
  if (data?.rejected === true) {
    return `生成被拒绝：${data.reason ?? "F1 工作流校验失败"}`;
  }
  if (!data?.normalization) {
    return `生成返回异常：缺少 normalization。原始值前 500 字：${JSON.stringify(value)?.slice(0, 500) ?? "(null)"}`;
  }
  const lines = ["【结论】"];
  if (data.normalization.status === "needInput") {
    lines.push("还需要补充需求，当前不生成配置：");
    for (const question of data.normalization.questions) lines.push(`  ? ${question}`);
    for (const warning of data.normalization.issues) lines.push(`  - 输入问题：${warning}`);
    return lines.join("\n");
  }
  if (data.hardStop && !data.estimateAnalysis) {
    lines.push(`硬停止：${data.hardStop.reason}`);
    lines.push("本轮不允许用模型手工拼装配置绕过估算草案；请修正候选后重新走行情/回执流程。");
    for (const issue of data.receiptIssues ?? []) {
      lines.push(`  - 回执 ${issue.receiptId}：${issue.reason}`);
    }
    return lines.join("\n");
  }
  if (data.estimateAnalysis) {
    const text = renderEstimateDraft(
      data.estimateAnalysis,
      data.receiptIssues ?? [],
      data.hardStop?.reason ?? null,
    );
    if (!data.f1Workflow) return text;
    return (
      `${text}\n\n【F1 工作流】${data.f1Workflow.workflowId} · ` +
      `${data.f1Workflow.status} · ${data.f1Workflow.expiresAt} 前有效`
    );
  }
  if (!data.result) {
    if (data.searchPlan) {
      const lines = renderSearchPlan(data.searchPlan);
      if (data.f1Workflow) {
        lines.push(
          "",
          "【F1 工作流】",
          `  workflowId=${data.f1Workflow.workflowId}（${data.f1Workflow.expiresAt} 前有效）`,
          "  该会话已进入 F1：后续整机生成必须走本工具并产生 generationReceipt；",
          "  手工拼一份 itemsText/build 再调用 zhuangji_audit 会被拒绝。",
        );
      }
      return lines.join("\n");
    }
    lines.push("需求已归一化，但生成结果缺失；不能据此推荐配置。");
    return lines.join("\n");
  }
  if (data.result.status === "infeasible") {
    lines.push("当前没有可买且预算可行的完整配置。");
    if (data.result.minimumBudgetCents !== null) {
      lines.push(`最低观察价：${formatCny(data.result.minimumBudgetCents)}`);
    }
    for (const gap of data.result.gaps) lines.push(`  - ${gap.description}`);
    if (data.searchPlan) {
      lines.push("", "【下一步搜索计划】");
      lines.push(...renderSearchPlan(data.searchPlan).slice(2));
    }
    return lines.join("\n");
  }
  lines.push(`已生成 ${data.result.options.length} 档可买配置。`);
  if (data.f1Workflow) {
    lines.push(
      `F1 工作流 ${data.f1Workflow.workflowId} 已绑定本次生成结果；复检必须原样交回这些 Build。`,
    );
  }
  if (data.result.minimumBudgetCents !== null) {
    lines.push(`最低可行价：${formatCny(data.result.minimumBudgetCents)}`);
  }
  for (const assumption of data.normalization.assumptions) {
    lines.push(`  - 假设：${assumption}`);
  }

  lines.push("", "【数据】");
  const composedById = new Map(
    (data.analysis?.composition?.candidates ?? []).map((candidate) => [
      candidate.build.id,
      candidate,
    ]),
  );
  data.result.options.forEach((option, index) =>
    lines.push(...renderOption(option, index, composedById.get(option.build.id))),
  );

  lines.push("", "【依据】");
  if (data.analysis) {
    lines.push(
      `计划预算：${formatCny(data.analysis.anchors.allocation.planningBudgetCents)}；` +
        `锚件顺序：${data.analysis.anchors.allocation.anchorOrder.join(" → ")}`,
    );
    const rejectedCandidates =
      (data.analysis.composition?.rejectedCandidates.length ?? 0) +
      data.analysis.anchors.rejected.length;
    lines.push(`被拒候选：${rejectedCandidates} 条；兼容组合被拒：${
      data.analysis.composition?.rejectedCompositions.length ?? 0
    } 组。`);
    for (const rejected of data.analysis.anchors.rejected.slice(0, 8)) {
      lines.push(`  - ${rejected.candidate.rawText}：${rejected.reason}`);
    }
    for (const rejected of data.analysis.composition?.rejectedCandidates.slice(0, 8) ?? []) {
      lines.push(`  - ${rejected.candidate.rawText}：${rejected.reason}`);
    }
    for (const issue of data.receiptIssues ?? []) {
      lines.push(`  - 未采纳回执 ${issue.receiptId}：${issue.reason}`);
    }
  }
  for (const gap of data.result.gaps) lines.push(`  - [${gap.kind}] ${gap.description}`);
  lines.push("", `【生成版本】${PLUGIN_VERSION}`);
  return lines.join("\n");
}

export function createBuildTool(dataRoot: string) {
  return defineTool({
    name: "zhuangji_build",
    description:
      "根据归一化需求和 DSH 联网搜索候选生成 1–3 档可买配置。" +
      "也可以传 planOnly=true 先获取平台搜索计划。候选价格必须先用 zhuangji_verify_price 抓页并取得 receiptId；" +
      "候选兼容性规格必须先用 zhuangji_verify_spec 抓页并取得规格 receiptId；" +
      "用户自己确认的报价走 confirmedQuotes，不强制抓页。",
    parameters: {
      requirement: {
        type: "object",
        required: true,
        additionalProperties: true,
        description: "Requirement JSON；缺预算/用途/分辨率时返回 needInput。",
      },
      cpuGpuCandidates: {
        type: "array",
        items: { type: "object", additionalProperties: true },
        description:
          "DSH 搜索到的 CPU/GPU 候选：{category,brand,model,rawText,priceCents,specReceiptIds,offer{receiptId}}。" +
          "offer.receiptId 必须是 zhuangji_verify_price 的 product 回执；" +
          "specReceiptIds 必须来自 zhuangji_verify_spec。declared 由回执重造，模型自报规格不参与生成。",
      },
      componentCandidates: {
        type: "array",
        items: { type: "object", additionalProperties: true },
        description:
          "DSH 搜索到的主板/内存/硬盘/电源/散热/机箱候选；字段形状与 cpuGpuCandidates 相同。" +
          "offer 必须带 product receiptId，且必须提供 zhuangji_verify_spec 的 specReceiptIds。",
      },
      estimateCandidates: {
        type: "array",
        items: { type: "object", additionalProperties: true },
        description:
          "行情估算候选：{receiptId,category,specReceiptIds,rawText?}。receiptId 必须来自 " +
          "zhuangji_verify_price 的 estimate 回执，specReceiptIds 必须来自 zhuangji_verify_spec；" +
          "品牌/型号/价格区间/关键规格/页面标题/日期/引用全部以回执为准。" +
          "套装每个成员各传一条、共用同一个价格 receiptId。",
      },
      confirmedQuotes: {
        type: "array",
        items: { type: "object", additionalProperties: true },
        description:
          "用户逐件确认的电商报价：{category,bundleId?,brand,model,priceCents,members?,offer{platform,sourceUrl,observedAt}}。" +
          "这是用户提供证据，不强制抓页；必须有商品链接、到手价和确认时间。套装确认传 bundleId、套装总价和 members。",
      },
      selectedOptionId: {
        type: "string",
        description: "用户选择的估算路线 ID；不传时使用第一条路线。",
      },
      planOnly: {
        type: "boolean",
        description: "true 时只返回平台搜索计划，不生成方案；首次搜索前建议先调用。",
      },
      f1WorkflowId: {
        type: "string",
        description:
          "planOnly 返回的 F1 工作流 ID。同一会话已进入 F1 时必须原样传回，" +
          "不能跳过它手工拼配置；工具会拒绝过期或不属于当前会话的工作流。",
      },
    },
    timeoutMs: 10_000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderBuildValue(value) }],
    },
    execute: async (args, exec) => {
      const normalization = normalizeRequirement(args.requirement);
      const layer: NormalizationLayer = {
        status: normalization.status,
        questions: normalization.questions,
        issues: normalization.issues,
        assumptions: normalization.assumptions,
      };
      if (normalization.status === "needInput" || normalization.requirement === null) {
        return {
          normalization: layer as unknown as JsonValue,
          result: null,
          analysis: null,
          searchPlan: null,
          estimateAnalysis: null,
        };
      }
      const requirement = normalization.requirement as Requirement;
      const now = new Date().toISOString();
      const sessionId = sessionIdOf(exec as unknown as ToolExecutionLike) ?? "unscoped";
      const requirementHash = requirementFingerprint(requirement);
      let f1Workflow: F1WorkflowRecord | null = null;
      if (typeof args.f1WorkflowId === "string" && args.f1WorkflowId.trim() !== "") {
        const active = await readF1Workflow(dataRoot, sessionId, now);
        if (
          active === null ||
          active.workflowId !== args.f1WorkflowId.trim() ||
          active.requirementHash !== requirementHash
        ) {
          return {
            normalization: layer as unknown as JsonValue,
            result: null,
            analysis: null,
            searchPlan: null,
            estimateAnalysis: null,
            rejected: true,
            reason:
              "f1WorkflowId 不存在、已过期、不属于当前会话，或与当前需求不一致。" +
              "请重新调用 zhuangji_build(planOnly=true) 获取新的工作流，不能手工拼装绕过。",
          };
        }
        f1Workflow = active;
      }
      if (args.planOnly === true) {
        const workflow = await beginF1Workflow(dataRoot, sessionId, requirementHash, now);
        return {
          normalization: layer as unknown as JsonValue,
          result: null,
          analysis: null,
          searchPlan: createGenerationSearchPlan(requirement, now) as unknown as JsonValue,
          estimateAnalysis: null,
          f1Workflow: {
            workflowId: workflow.workflowId,
            expiresAt: workflow.expiresAt,
            status: workflow.status,
          },
        };
      }
      if (f1Workflow === null) {
        const active = await readF1Workflow(dataRoot, sessionId, now);
        if (active !== null && active.requirementHash === requirementHash) {
          f1Workflow = active;
        } else {
          f1Workflow = await beginF1Workflow(dataRoot, sessionId, requirementHash, now);
        }
      }
      if (Array.isArray(args.estimateCandidates)) {
        const resolved = await resolveEstimateInputs(dataRoot, args.estimateCandidates, now);
        const estimateAnalysis = createEstimateDraft(
          requirement,
          resolved.candidates as unknown as MarketEstimateCandidateInput[],
          userConfirmedQuotes(args.confirmedQuotes, now),
          now,
          args.selectedOptionId,
        );
        if (!estimateAnalysis.draft) {
          const reason =
            estimateAnalysis.gaps.map((gap) => gap.description).join("；") ||
            "估算草案不可用";
          await writeHardStop(dataRoot, requirement, reason, now);
          return {
            normalization: layer as unknown as JsonValue,
            result: null,
            analysis: null,
            searchPlan: createGenerationSearchPlan(requirement, now) as unknown as JsonValue,
            estimateAnalysis: estimateAnalysis as unknown as JsonValue,
            receiptIssues: resolved.issues as unknown as JsonValue,
            hardStop: { reason } as unknown as JsonValue,
            f1Workflow: {
              workflowId: f1Workflow.workflowId,
              expiresAt: f1Workflow.expiresAt,
              status: f1Workflow.status,
            },
          };
        }
        await clearHardStop(dataRoot);
        await attachGenerationReceipts(
          dataRoot,
          [
            estimateAnalysis.draft.build,
            ...estimateAnalysis.draft.options.map((option) => option.build),
          ],
          now,
        );
        const bound = await bindGeneratedBuilds(
          dataRoot,
          sessionId,
          f1Workflow.workflowId,
          generatedBindings([
            estimateAnalysis.draft.build,
            ...estimateAnalysis.draft.options.map((option) => option.build),
          ]),
          now,
        );
        if (bound.workflow) f1Workflow = bound.workflow;
        // 估算回执要跨多轮确认复用；全部确认完成后再消费，避免第二轮读不到回执。
        if (estimateAnalysis.draft.status === "ready") {
          await consumePriceReceipts(dataRoot, resolved.receiptIds);
        }
        return {
          normalization: layer as unknown as JsonValue,
          result: null,
          analysis: null,
          searchPlan: createGenerationSearchPlan(requirement, now) as unknown as JsonValue,
          estimateAnalysis: estimateAnalysis as unknown as JsonValue,
          receiptIssues: resolved.issues as unknown as JsonValue,
          hardStop: null,
          f1Workflow: {
            workflowId: f1Workflow.workflowId,
            expiresAt: f1Workflow.expiresAt,
            status: f1Workflow.status,
          },
        };
      }
      const hardStopReason = await readHardStop(dataRoot, requirement, now);
      if (hardStopReason !== null) {
        return {
          normalization: layer as unknown as JsonValue,
          result: null,
          analysis: null,
          searchPlan: createGenerationSearchPlan(requirement, now) as unknown as JsonValue,
          estimateAnalysis: null,
          receiptIssues: [],
          hardStop: { reason: hardStopReason } as unknown as JsonValue,
          f1Workflow: {
            workflowId: f1Workflow.workflowId,
            expiresAt: f1Workflow.expiresAt,
            status: f1Workflow.status,
          },
        };
      }
      const cpuGpu = await resolveDirectInputs(
        dataRoot,
        args.cpuGpuCandidates,
        now,
        "cpuGpu",
      );
      const components = await resolveDirectInputs(
        dataRoot,
        args.componentCandidates,
        now,
        "component",
      );
      const analysis = analyzeGeneration({
        requirement,
        cpuGpuCandidates: cpuGpu.candidates as unknown as GenerationCandidateInput[],
        componentCandidates: components.candidates as unknown as ComponentCandidateInput[],
        now,
      });
      await attachGenerationReceipts(
        dataRoot,
        analysis.result?.options.map((option) => option.build) ?? [],
        now,
      );
      const generated = analysis.result?.options.map((option) => option.build) ?? [];
      if (generated.length > 0) {
        const bound = await bindGeneratedBuilds(
          dataRoot,
          sessionId,
          f1Workflow.workflowId,
          generatedBindings(generated),
          now,
        );
        if (bound.workflow) f1Workflow = bound.workflow;
      }
      if (analysis.result?.status === "feasible") {
        await clearHardStop(dataRoot);
        await consumePriceReceipts(dataRoot, [...cpuGpu.receiptIds, ...components.receiptIds]);
      }
      return {
        normalization: layer as unknown as JsonValue,
        result: analysis.result as unknown as JsonValue,
        analysis: analysis as unknown as JsonValue,
        searchPlan: analysis.searchPlan as unknown as JsonValue,
        estimateAnalysis: null,
        receiptIssues: [...cpuGpu.issues, ...components.issues] as unknown as JsonValue,
        hardStop: null,
        f1Workflow: {
          workflowId: f1Workflow.workflowId,
          expiresAt: f1Workflow.expiresAt,
          status: f1Workflow.status,
        },
      };
    },
  });
}
