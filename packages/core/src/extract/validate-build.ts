/**
 * T-2.4 validateBuildInput：LLM 抽取出的 Build JSON 的**校验 + 规范化 + 缺口登记**。
 *
 * 依据 P1：文本解析由 LLM 做，但**产出的结构必须被校验** ——
 * 缺字段、类型错、型号不存在都要如实记账，不能静默通过。
 *
 * 规范化原则（全部确定性，零猜测）：
 *  - **不编造事实**：不替用户补型号、不把库里的型号名当成用户原文
 *  - **不丢信息**：无法归类的项保留（归 `other`），原文缺失用显式占位并记账
 *  - **单位不猜**：价格只接受 number（整数「分」）；字符串一律视为未获取（可能是"元"）
 *  - 每一步改动都产出诊断（path / problem / action），供审计与调试
 */

import type {
  BudgetStatus,
  Build,
  BuildItem,
  Catalog,
  Category,
  MatchConfidence,
} from "../model/index.ts";
import {
  ALLOWED_FIELDS,
  NUMERIC_RANGES,
  SPEC_NUMBER_ARRAY_FIELDS,
  SPEC_STRING_ARRAY_FIELDS,
} from "../catalog/spec-observations.ts";
import { sumCents } from "../money.ts";

export interface BuildInputDiagnostic {
  /** 出问题的字段路径，如 "items[2].category" 或 "knownTotalCents" */
  path: string;
  /** 问题描述（人话） */
  problem: string;
  /** 我们做了什么（补默认值 / 归一化 / 保留原样并交由报告层记账） */
  action: string;
}

export interface ValidateBuildResult {
  /** 规范化后的 Build（永远可安全交给 auditBuild） */
  build: Build;
  diagnostics: BuildInputDiagnostic[];
}

const CATEGORIES: readonly Category[] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
  "monitor",
  "keyboard_mouse",
  "fan",
  "os",
  "other",
];

const CONFIDENCES: readonly MatchConfidence[] = ["exact", "high", "low", "none"];
const BUDGET_STATUSES: readonly BudgetStatus[] = [
  "feasible",
  "tight",
  "over",
  "infeasible",
  "unknown",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 正整数字符串 → number；其余（含小数/负/带单位）→ null（不猜） */
function asPositiveInt(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number.parseInt(v.trim(), 10);
    return n > 0 ? n : null;
  }
  return null;
}

/**
 * 规范化一份 LLM 产出的 Build JSON。
 *
 * @param raw 未校验的输入（任意形状）
 * @param catalog 型号库（用于诊断 partId 是否可解析）
 * @param now 当前时间（ISO 8601，注入以便测试确定）
 */
export function validateBuildInput(
  raw: unknown,
  catalog: Catalog,
  now: string,
): ValidateBuildResult {
  const diagnostics: BuildInputDiagnostic[] = [];
  const note = (path: string, problem: string, action: string): void => {
    diagnostics.push({ path, problem, action });
  };

  if (!isRecord(raw)) {
    note(
      "(root)",
      `输入不是对象（实际：${Array.isArray(raw) ? "数组" : typeof raw}）`,
      "按空配置单处理",
    );
    raw = {};
  }
  const src = raw as Record<string, unknown>;

  // —— 配置单项 ——
  const rawItems = src.items;
  if (!Array.isArray(rawItems)) {
    note(
      "items",
      rawItems === undefined ? "缺少 items 数组" : `items 不是数组（实际：${typeof rawItems}）`,
      "按空配置单处理",
    );
  }
  const items: BuildItem[] = [];
  const inputItems: unknown[] = Array.isArray(rawItems) ? rawItems : [];
  inputItems.forEach((it, i) => {
    const p = `items[${i}]`;
    if (!isRecord(it)) {
      note(p, `该项不是对象（实际：${typeof it}）`, "丢弃该项（无法定位任何字段）");
      return;
    }

    // category：缺失/非法 → 归 other（不丢项、不猜品类）
    let category = it.category as Category;
    if (typeof category !== "string" || !CATEGORIES.includes(category)) {
      note(
        `${p}.category`,
        category === undefined ? "缺少 category" : `category 非法：${JSON.stringify(category)}`,
        `归为 "other" 并保留原文，绝不按上下文猜测品类`,
      );
      category = "other";
    }

    // partId：保留原样；不可解析的交给报告层如实记 unmatchedPart（P5）
    let partId: string | null;
    if (it.partId === null || it.partId === undefined) partId = null;
    else if (typeof it.partId === "string" && it.partId !== "") partId = it.partId;
    else {
      note(`${p}.partId`, `partId 类型非法：${JSON.stringify(it.partId)}`, "按未匹配处理（null）");
      partId = null;
    }
    if (partId !== null && !catalog.byId.has(partId)) {
      note(
        `${p}.partId`,
        `partId「${partId}」不在型号库中`,
        "保留原值不篡改（报告层将记 unmatchedPart 并生成问卖家话术）",
      );
    }

    // rawText：必填；缺失用显式占位（不用 ""，契约 §1.4 禁止空串表示缺失）
    let rawText: string;
    if (typeof it.rawText === "string" && it.rawText.trim() !== "") {
      rawText = it.rawText;
    } else {
      note(
        `${p}.rawText`,
        "缺少原文（rawText）",
        `以占位符「（原文缺失｜category=${category}）」标记缺失`,
      );
      rawText = `（原文缺失｜category=${category}）`;
    }

    // quantity：字符串数字严格解析；其余 → 1 并记账
    let quantity = 1;
    if (it.quantity === undefined) {
      note(`${p}.quantity`, "缺少 quantity", "按 1 件处理");
    } else {
      const q = asPositiveInt(it.quantity);
      if (q === null) {
        note(
          `${p}.quantity`,
          `quantity 非法：${JSON.stringify(it.quantity)}（要求正整数）`,
          "按 1 件处理（数量不猜，如「两根」应写成 2）",
        );
      } else {
        quantity = q;
        if (typeof it.quantity === "string") {
          note(
            `${p}.quantity`,
            `quantity 是字符串：${JSON.stringify(it.quantity)}`,
            `归一为数字 ${q}`,
          );
        }
      }
    }

    // matchConfidence：非法 → 按最保守值（有 partId → low；无 → none）
    let matchConfidence = it.matchConfidence as MatchConfidence;
    if (typeof matchConfidence !== "string" || !CONFIDENCES.includes(matchConfidence)) {
      const fallback: MatchConfidence = partId === null ? "none" : "low";
      note(
        `${p}.matchConfidence`,
        matchConfidence === undefined
          ? "缺少 matchConfidence"
          : `matchConfidence 非法：${JSON.stringify(matchConfidence)}`,
        `按最保守值 "${fallback}" 处理`,
      );
      matchConfidence = fallback;
    }
    if (partId === null && matchConfidence !== "none") {
      note(
        `${p}.matchConfidence`,
        `partId 为 null 但置信度为 "${matchConfidence}"（契约要求必为 "none"）`,
        '归一为 "none"',
      );
      matchConfidence = "none";
    }

    // priceCents：**只接受 number**（整数「分」）。
    // 字符串不解析（"1999" 极可能是「元」，按分解析会差 100 倍 —— 单位不猜）。
    let priceCents: number | null = null;
    if (it.priceCents === null || it.priceCents === undefined) {
      priceCents = null;
    } else if (
      typeof it.priceCents === "number" &&
      Number.isInteger(it.priceCents) &&
      it.priceCents > 0
    ) {
      priceCents = it.priceCents;
    } else {
      note(
        `${p}.priceCents`,
        `价格非法：${JSON.stringify(it.priceCents)}（要求 number 且为正整数「分」；缺失必须是 null）`,
        "按未获取处理（null）——字符串可能是「元」，单位不猜",
      );
    }

    const candidates = Array.isArray(it.matchCandidates) ? it.matchCandidates : [];
    if (!Array.isArray(it.matchCandidates) && it.matchCandidates !== undefined) {
      note(`${p}.matchCandidates`, "matchCandidates 不是数组", "按空数组处理");
    }
    const priceRefs = Array.isArray(it.priceRefs) ? it.priceRefs : [];

    // bundleId：原子套装价格单元（契约 v1.13）。非法值按未设置处理并记账。
    let bundleId: string | null = null;
    if (it.bundleId !== undefined && it.bundleId !== null) {
      if (typeof it.bundleId === "string" && it.bundleId.trim() !== "") {
        bundleId = it.bundleId.trim();
      } else {
        note(
          `${p}.bundleId`,
          `bundleId 非法：${JSON.stringify(it.bundleId)}`,
          "按未设置套装处理",
        );
      }
    }

    // declared：用户/文本已写明的关键规格（契约 v1.7）。
    // 键必须属于该品类白名单，值类型与合理范围同运行时观测（`spec-observations.ts`）。
    // 非法键/值一律剔除并记账——绝不能把 30mm、3000W 这类明显错误送进判定链。
    let declared: BuildItem["declared"];
    if (it.declared !== undefined && it.declared !== null) {
      if (!isRecord(it.declared)) {
        note(
          `${p}.declared`,
          `declared 不是对象（实际：${Array.isArray(it.declared) ? "数组" : typeof it.declared}）`,
          "丢弃声明规格（无法按品类校验）",
        );
      } else {
        const allowed = ALLOWED_FIELDS[category];
        const kept: NonNullable<BuildItem["declared"]> = {};
        for (const [field, value] of Object.entries(it.declared)) {
          if (!allowed || !allowed.includes(field)) {
            note(
              `${p}.declared.${field}`,
              `字段 ${field} 不属于品类 ${category} 的可声明字段`,
              "丢弃该字段（不猜字段含义）",
            );
            continue;
          }
          if (SPEC_STRING_ARRAY_FIELDS.has(field)) {
            if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
              note(
                `${p}.declared.${field}`,
                `字段 ${field} 需要 string[]（实际：${JSON.stringify(value)}）`,
                "丢弃该字段",
              );
              continue;
            }
            kept[field] = value;
            continue;
          }
          if (SPEC_NUMBER_ARRAY_FIELDS.has(field)) {
            if (!Array.isArray(value) || value.some((v) => typeof v !== "number")) {
              note(
                `${p}.declared.${field}`,
                `字段 ${field} 需要 number[]（实际：${JSON.stringify(value)}）`,
                "丢弃该字段",
              );
              continue;
            }
            const range = NUMERIC_RANGES[field];
            if (
              range &&
              value.some(
                (entry) =>
                  !Number.isFinite(entry) || entry < range[0] || entry > range[1],
              )
            ) {
              note(
                `${p}.declared.${field}`,
                `字段 ${field} 的取值超出合理范围 ${range[0]}–${range[1]}`,
                "丢弃该字段（明显是笔误或单位错误）",
              );
              continue;
            }
            kept[field] = value;
            continue;
          }
          if (
            typeof value !== "string" &&
            typeof value !== "number" &&
            typeof value !== "boolean"
          ) {
            note(
              `${p}.declared.${field}`,
              `字段 ${field} 的取值类型不受支持（实际：${JSON.stringify(value)}）`,
              "丢弃该字段",
            );
            continue;
          }
          if (typeof value === "number") {
            const range = NUMERIC_RANGES[field];
            if (!Number.isFinite(value)) {
              note(`${p}.declared.${field}`, `字段 ${field} 不是有限数字`, "丢弃该字段");
              continue;
            }
            if (range && (value < range[0] || value > range[1])) {
              note(
                `${p}.declared.${field}`,
                `字段 ${field} 的取值 ${value} 超出合理范围 ${range[0]}–${range[1]}`,
                "丢弃该字段（明显是笔误或单位错误）",
              );
              continue;
            }
          }
          kept[field] = value;
        }
        if (Object.keys(kept).length > 0) declared = kept;
      }
    }

    items.push({
      category,
      quantity,
      partId,
      rawText,
      matchConfidence,
      matchCandidates: candidates as BuildItem["matchCandidates"],
      priceCents,
      priceRefs: priceRefs as BuildItem["priceRefs"],
      ...(bundleId !== null ? { bundleId } : {}),
      ...(declared ? { declared } : {}),
    });
  });

  // —— 顶层字段 ——
  const id = typeof src.id === "string" && src.id !== "" ? src.id : `build-input-${now}`;
  if (typeof src.id !== "string" || src.id === "")
    note("id", "缺少 id", `按 "${id}" 生成（确定性）`);

  // 合计：由规范化后的价格确定性求和，不采信输入里的数字（防止与 items 不一致）
  // 套装价格只计一次：同一 bundleId 的成员共享整包价，不能逐项相加。
  const singlePrices: number[] = [];
  const bundlePrices = new Map<string, Set<number>>();
  for (const item of items) {
    if (item.bundleId) {
      if (item.priceCents !== null) {
        const prices = bundlePrices.get(item.bundleId) ?? new Set<number>();
        prices.add(item.priceCents);
        bundlePrices.set(item.bundleId, prices);
      }
    } else if (item.priceCents !== null) {
      singlePrices.push(item.priceCents);
    }
  }
  let bundleTotalCents = 0;
  let bundlePricesConsistent = true;
  for (const [bundleId, prices] of bundlePrices) {
    if (prices.size > 1) {
      bundlePricesConsistent = false;
      note(
        "knownTotalCents",
        `套装 ${bundleId} 的成员价格不一致：${[...prices].sort((a, b) => a - b).join(" / ")} 分`,
        "合计按第一项价格计一次；请修正为同一个整包价",
      );
    }
    bundleTotalCents += [...prices][0] ?? 0;
  }
  const knownTotalCents = sumCents([...singlePrices, ...(bundleTotalCents > 0 ? [bundleTotalCents] : [])]);
  const totalIsComplete =
    items.length > 0 &&
    items.every((it) => it.priceCents !== null) &&
    bundlePricesConsistent;
  if (typeof src.knownTotalCents === "number" && src.knownTotalCents !== knownTotalCents) {
    note(
      "knownTotalCents",
      `输入合计 ${src.knownTotalCents} 与逐项求和 ${knownTotalCents} 不一致`,
      "以逐项求和为准（合计必须可由 items 复算）",
    );
  }

  let budgetStatus = src.budgetStatus as BudgetStatus;
  if (typeof budgetStatus !== "string" || !BUDGET_STATUSES.includes(budgetStatus)) {
    note(
      "budgetStatus",
      budgetStatus === undefined
        ? "缺少 budgetStatus"
        : `budgetStatus 非法：${JSON.stringify(budgetStatus)}`,
      '按 "unknown" 处理',
    );
    budgetStatus = "unknown";
  }

  const originRaw = isRecord(src.origin) ? src.origin : {};
  if (!isRecord(src.origin))
    note("origin", "缺少或非法 origin", '按 { kind: "userText", rawText: null, label: null } 处理');
  const origin = {
    kind: (["userText", "userManual", "vendor", "generated", "zolLike"].includes(
      String(originRaw.kind),
    )
      ? originRaw.kind
      : "userText") as Build["origin"]["kind"],
    rawText: typeof originRaw.rawText === "string" ? originRaw.rawText : null,
    label: typeof originRaw.label === "string" ? originRaw.label : null,
  };

  const createdAt = typeof src.createdAt === "string" && src.createdAt !== "" ? src.createdAt : now;
  if (createdAt === now && src.createdAt !== now)
    note("createdAt", "缺少 createdAt", `按当前时间 ${now} 处理`);

  let generationReceipt: Build["generationReceipt"] = null;
  if (src.generationReceipt !== undefined && src.generationReceipt !== null) {
    const receipt = isRecord(src.generationReceipt) ? src.generationReceipt : null;
    if (
      receipt &&
      typeof receipt.receiptId === "string" &&
      receipt.receiptId !== "" &&
      typeof receipt.issuedAt === "string" &&
      !Number.isNaN(Date.parse(receipt.issuedAt)) &&
      typeof receipt.expiresAt === "string" &&
      !Number.isNaN(Date.parse(receipt.expiresAt)) &&
      typeof receipt.buildHash === "string" &&
      receipt.buildHash !== "" &&
      receipt.tool === "zhuangji_build"
    ) {
      generationReceipt = {
        receiptId: receipt.receiptId,
        issuedAt: receipt.issuedAt,
        expiresAt: receipt.expiresAt,
        buildHash: receipt.buildHash,
        tool: "zhuangji_build",
      };
    } else {
      note(
        "generationReceipt",
        "generationReceipt 形状非法",
        "按无回执处理（生成的配置单会被体检工具拒绝）",
      );
    }
  }

  return {
    build: {
      id,
      items,
      knownTotalCents,
      totalIsComplete,
      budgetStatus,
      origin,
      createdAt,
      ...(generationReceipt ? { generationReceipt } : {}),
    },
    diagnostics,
  };
}
