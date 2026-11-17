/**
 * T-2.5 `reconcileBuildTitles`：把 `rawText` 与 `partId` 对齐（design/11 §5.1 数据流第 ② 步的落地）。
 *
 * ## 为什么需要它
 *
 * LLM 拿不到合法 `partId`：插件不暴露型号库检索接口，而真实库的 partId 体系与任何
 * fixture 都不同（实测 ZOL fixture 的 10 个 partId 在真实库中 0/10 存在）。
 * 于是 LLM 唯一诚实的做法是填 `partId: null` + 保留 `rawText`，
 * 而 `partId: null` → `resolveParts` 解析不出 → **该项完全无法体检**。
 *
 * 实测：真实配置单 10 项全填 null → `mustClarify` 10/10、**0 条体检结论**。
 * 本函数用确定性匹配器把 `rawText` 落到 `partId`，让诚实路径也能出结论。
 *
 * ## 两个方向都要防（这是 T-2.3「误配率 ≈ 0」在插件入口的落实）
 *
 * | 方向 | 现象 | 处理 |
 * |---|---|---|
 * | LLM 填 `null` | 全部退化「问卖家」，体检无结论 | 匹配成功 → **补上 partId** |
 * | LLM 填了一个**恰好存在**的 partId | 全链路无感知，可能把 A 的规格/价格挂到 B 上 | 与 `rawText` 矛盾 → **不采信** |
 *
 * 🚨 仅比对「匹配器给的结果 vs LLM 给的 partId」**抓不到**矛盾：
 *    匹配器对「标题写 8GB 而库里只有 16GB」的输入会**拒答**（返回 null），
 *    不是返回另一个型号。所以必须**用标题里写明的规格去交叉校验已指认的型号**
 *    （复用 `specCrossCheck`）。
 *
 * ## 判定规则：`rawText` 是证据，匹配器是它的确定性裁判（P1）
 *
 * 1. 匹配器能解析出型号 → **以匹配器为准**（与 LLM 声称的不同则降级并记账）
 * 2. 匹配器拒答：
 *    - LLM 的 partId 与 `rawText` 的规格**矛盾** → 置 `null`（交 mustClarify 问卖家）
 *    - 不矛盾 → 保留 LLM 的 partId，但**降为 `low`**（我们无法确认，交用户核对）
 * 3. 无 `rawText` 可依据（占位符）→ 原样保留，不作判定
 */

import type { Build, BuildItem, Catalog, MatchConfidence } from "../model/index.ts";
import { sourceQuoteContainsValue } from "../catalog/spec-observations.ts";
import { matchByTitle, specCrossCheck, type ExtractedFields } from "./match.ts";

/** `validateBuildInput` 对缺失原文使用的占位符前缀（契约 §1.4 禁止用 "" 表示缺失） */
const RAW_TEXT_PLACEHOLDER_PREFIX = "（原文缺失";

/**
 * 把「从标题里确定性抽到的关键规格」写成 `declared`（契约 v1.7）。
 *
 * 🚨 只在**没匹配到 SKU** 时调用：匹配成功时以型号库为准，避免声明值与库值打架。
 * 这些值来自标题文本的正则抽取（不是 LLM），但仍然**不是官方数据**——
 * 构造瞬时 Part 时统一标 `unknown` 权威等级，H 级规则会产出「未核实」缺口。
 */
function declaredFromTitle(
  category: BuildItem["category"],
  f: ExtractedFields,
  rawText: string,
): Record<string, string | number | boolean | string[]> | null {
  const out: Record<string, string | number | boolean | string[]> = {};
  const put = (k: string, v: unknown): void => {
    if (v === undefined || v === null) return;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v)) out[k] = v as string[];
  };

  /**
   * 电源型号里的 3–4 位数通常就是瓦数（`FOCUS GX-850` / `RM1000x` / `WD750K`）。
   * 🚨 这里能安全使用，是因为**调用方已经知道品类是 psu**（配置单项的 category），
   * 不依赖标题里出现"电源"二字；范围限定 300–2000 避免把 120mm/80+ 之类当瓦数。
   */
  const wattageFromModel = (text: string): number | null => {
    for (const m of text.matchAll(/\b(\d{3,4})\b/g)) {
      const n = Number.parseInt(m[1], 10);
      if (n >= 300 && n <= 2000) return n;
    }
    return null;
  };

  switch (category) {
    case "cpu":
      put("socket", f.cpuSocket);
      // 插槽决定内存代际支持范围（CPU 内存控制器同时支持两者时都给）：
      // LGA1700 的 12–14 代同时支持 DDR4/DDR5；AM5 只支持 DDR5；AM4 只支持 DDR4。
      if (f.cpuSocket === "LGA1700") put("memoryTypes", ["DDR4", "DDR5"]);
      else if (f.cpuSocket === "AM5" || f.cpuSocket === "LGA1851") put("memoryTypes", ["DDR5"]);
      else if (f.cpuSocket === "AM4") put("memoryTypes", ["DDR4"]);
      break;
    case "motherboard":
      put("socket", f.mbSocket);
      put("chipset", f.chipsetNorm);
      put("formFactor", f.mbFormFactor);
      put("memoryType", f.memoryType);
      break;
    case "gpu":
      put("chipset", f.chipsetNorm);
      put("vramGb", f.vramGb);
      break;
    case "psu":
      put("wattageW", f.wattageW ?? wattageFromModel(rawText) ?? undefined);
      put("efficiency", f.psuEfficiency);
      put("modular", f.psuModular);
      break;
    case "memory":
      put("memoryType", f.memoryType);
      put("speedMts", f.speedMts);
      put("kitCount", f.kitCount);
      put("perStickGb", f.perStickGb);
      put(
        "totalCapacityGb",
        f.kitCount !== undefined && f.perStickGb !== undefined
          ? f.kitCount * f.perStickGb
          : f.capacityGb,
      );
      put("casLatency", f.casLatency);
      break;
    case "storage":
      put("capacityGb", f.capacityGb);
      put("interface", f.storageInterface);
      break;
    case "cooler":
      put("type", f.coolerType);
      put("radiatorSizeMm", f.radiatorMm);
      break;
    case "case": {
      const supported = ["EATX", "ATX", "MATX", "ITX"].filter((formFactor) =>
        sourceQuoteContainsValue("supportedFormFactors", [formFactor], rawText),
      );
      if (supported.length > 0) put("supportedFormFactors", supported);
      break;
    }
    default:
      break;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export type ReconcileAction =
  /** 原本 partId 为 null，匹配器补上了型号 */
  | "filled"
  /** LLM 的 partId 与匹配器一致 */
  | "agreed"
  /** 匹配器给出了**不同**的型号，已改用匹配器的结果 */
  | "replaced"
  /** 匹配器拒答且 LLM 的 partId 与 rawText 规格矛盾 → 置 null（交 mustClarify） */
  | "conflict-nulled"
  /** 匹配器拒答，但 partId 与 rawText 不矛盾 → 保留但降级 */
  | "unconfirmed"
  /** 匹配器拒答且原本就没有 partId → 维持未识别 */
  | "unmatched"
  /** partId 不在型号库中（报告层已有 unmatchedPart 机制） */
  | "partid-not-in-catalog"
  /** 无 rawText 可依据（占位符）→ 不作判定 */
  | "no-rawtext";

export interface ReconcileDiagnostic {
  index: number;
  action: ReconcileAction;
  /** 判定前的 partId */
  fromPartId: string | null;
  /** 判定后的 partId */
  toPartId: string | null;
  /** 人话说明（含矛盾的具体字段，如 "vramGb: 标题 8 vs 库 16"） */
  detail: string;
}

export interface ReconcileResult {
  /** 对齐后的 Build（永远可安全交给 auditBuild） */
  build: Build;
  diagnostics: ReconcileDiagnostic[];
}

/** 一致性判定用的置信度序：低 < 高，用于「取更保守值」 */
const CONFIDENCE_RANK: Record<MatchConfidence, number> = { none: 0, low: 1, high: 2, exact: 3 };

function moreConservative(a: MatchConfidence, b: MatchConfidence): MatchConfidence {
  return CONFIDENCE_RANK[a] <= CONFIDENCE_RANK[b] ? a : b;
}

/**
 * 用 `rawText` 校正每项的 `partId`。
 *
 * @param build 已过 `validateBuildInput` 的配置单（本函数不假设输入干净，但仍会防御）
 * @param catalog 型号库
 */
export function reconcileBuildTitles(build: Build, catalog: Catalog): ReconcileResult {
  const diagnostics: ReconcileDiagnostic[] = [];

  /**
   * 把标题里抽到的规格并进 declared。
   *
   * 原文确定性抽取值优先于模型提交值；两者冲突时保留抽取值并记账，
   * 避免模型用“声明”覆盖标题中已经明确写出的型号/板型。
   */
  const withDeclared = (it: BuildItem, f: ExtractedFields, index: number): BuildItem => {
    const fromTitle = declaredFromTitle(it.category, f, it.rawText);
    if (fromTitle === null) return it;
    const merged: NonNullable<BuildItem["declared"]> = { ...fromTitle };
    for (const [field, value] of Object.entries(it.declared ?? {})) {
      const extracted = fromTitle[field];
      if (extracted === undefined || JSON.stringify(extracted) === JSON.stringify(value)) {
        merged[field] = value;
        continue;
      }
      diagnostics.push({
        index,
        action: "unconfirmed",
        fromPartId: it.partId,
        toPartId: it.partId,
        detail: `声明字段 ${field}=${JSON.stringify(value)} 与原文确定性抽取值 ${JSON.stringify(
          extracted,
        )} 冲突；保留原文抽取值`,
      });
    }
    return { ...it, declared: merged };
  };

  const items: BuildItem[] = build.items.map((it, index) => {
    // 无原文可依据 → 不作判定（不猜）
    if (it.rawText.startsWith(RAW_TEXT_PLACEHOLDER_PREFIX)) {
      diagnostics.push({
        index,
        action: "no-rawtext",
        fromPartId: it.partId,
        toPartId: it.partId,
        detail: "缺少原文（rawText 为占位符），无法做标题匹配，保持原样",
      });
      return it;
    }

    // 把配置单项自带的类目作为候选池提示传下去 —— 调用方本来就知道类目，
    // 比让匹配器从标题里猜可靠得多（实测商品标题常常不含"散热器/机箱/电源"这类中文类别词）。
    const m = matchByTitle(catalog, it.rawText, { category: it.category });
    const extracted = m.extracted as unknown as ExtractedFields;

    // —— 情形 1：匹配器解析出了型号 → 以确定性结果为准 ——
    if (m.partId !== null) {
      if (it.partId === m.partId) {
        diagnostics.push({
          index,
          action: "agreed",
          fromPartId: it.partId,
          toPartId: m.partId,
          detail: `与匹配器一致（confidence=${m.confidence}）`,
        });
        return {
          ...it,
          matchConfidence: m.confidence,
          matchCandidates: m.candidates,
        };
      }
      diagnostics.push({
        index,
        action: it.partId === null ? "filled" : "replaced",
        fromPartId: it.partId,
        toPartId: m.partId,
        detail:
          it.partId === null
            ? `由标题匹配补全（confidence=${m.confidence}）`
            : `原 partId 与标题匹配结果不符，已改用匹配器结果（confidence=${m.confidence}）`,
      });
      return {
        ...it,
        partId: m.partId,
        // 与 LLM 声称不符时降级：我们对「换成了另一个型号」这件事要保守
        matchConfidence: it.partId === null ? m.confidence : moreConservative("low", m.confidence),
        matchCandidates: m.candidates,
      };
    }

    // —— 情形 2：匹配器拒答 ——
    if (it.partId === null) {
      diagnostics.push({
        index,
        action: "unmatched",
        fromPartId: null,
        toPartId: null,
        detail: `标题不足以指认型号（confidence=${m.confidence}），保留 rawText 交 mustClarify`,
      });
      return {
        ...withDeclared(it, extracted, index),
        matchConfidence: "none",
        matchCandidates: m.candidates,
      };
    }

    // partId 非空：先看它是否真在库里（不在则交给报告层的 unmatchedPart 机制）
    const claimed = catalog.byId.get(it.partId);
    if (claimed === undefined) {
      diagnostics.push({
        index,
        action: "partid-not-in-catalog",
        fromPartId: it.partId,
        toPartId: it.partId,
        detail: "partId 不在型号库中，保持原值（报告层将记 unmatchedPart）",
      });
      return withDeclared(it, extracted, index);
    }

    // 🚨 关键：用标题里写明的规格交叉校验已指认的型号
    const conflict = specCrossCheck(extracted, claimed);
    if (conflict !== null) {
      diagnostics.push({
        index,
        action: "conflict-nulled",
        fromPartId: it.partId,
        toPartId: null,
        detail: `标题与型号规格矛盾（${conflict}）→ 不采信该 partId，交 mustClarify 问卖家`,
      });
      return { ...it, partId: null, matchConfidence: "none", matchCandidates: m.candidates };
    }

    diagnostics.push({
      index,
      action: "unconfirmed",
      fromPartId: it.partId,
      toPartId: it.partId,
      detail: `标题不足以独立确认该型号（confidence=${m.confidence}），保留但降为 low 交用户核对`,
    });
    return { ...it, matchConfidence: "low", matchCandidates: m.candidates };
  });

  return { build: { ...build, items }, diagnostics };
}
