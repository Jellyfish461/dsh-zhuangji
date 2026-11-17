/**
 * CoverageGap 收集（11 号文档 §6.4；20 号文档 §3.5 要求 4）。
 *
 * 「规则返回 null ≠ 没问题」。四类缺口必须显式记账，禁止静默省略：
 *  1. 字段缺失（值为 null/undefined）→ kind "specMissing"（T-0.4 / 契约 v1.4：
 *     型号库字段为 null 就是**我们的**数据缺口，不分 H/S —— 旧实现按 H/S 分流到
 *     lowAuthoritySpec / sourceUnavailable 的口径已被 v1.4 语义表取代）
 *  2. 品类缺件（配置单没有该品类，或型号未匹配）→ kind "partAbsent"
 *     （**用户的**输入缺口 —— 与第 1 类补救方向相反，不得混用）
 *  3. H 级规则依赖的字段只有 S3-aggregator / unknown 级来源（v1.2 A4/A5）
 *     → kind "lowAuthoritySpec"（字段存在但未经官方核对；T-0.3 起按次聚合为一条）
 *  4. partId === null 的配置单项 → kind "unmatchedPart"（另有 mustClarify 面向用户）
 *
 * 聚合（T-0.3）：第 3 类缺口全部同义（都在说「这个来源是聚合站」），实测一份干净的
 * ZOL 配置会产出 16 条同义重复，把结论层淹没。契约 §5.4 A4 只要求「报告须标注来源
 * 等级」一次 —— 故按次聚合为一条，description 列出全部受影响字段与规则名。
 *
 * 收集机制：基于每条规则的 requires 路径（"{short}.{field}"）对照 ResolvedParts
 * 的原始值逐条核对；同一路径 + 同一 kind 的缺口跨规则去重合并。
 */

import type {
  Build,
  CoreCategory,
  CoverageGap,
  Part,
  ResolvedParts,
  Rule,
} from "../model/index.ts";

const SHORT_TO_CATEGORY: Record<string, CoreCategory> = {
  cpu: "cpu",
  mb: "motherboard",
  mem: "memory",
  gpu: "gpu",
  psu: "psu",
  cooler: "cooler",
  case: "case",
  storage: "storage",
};

const CATEGORY_ZH: Record<CoreCategory, string> = {
  cpu: "CPU",
  motherboard: "主板",
  gpu: "显卡",
  memory: "内存",
  storage: "存储",
  psu: "电源",
  cooler: "散热器",
  case: "机箱",
};

/** 字段的人类可读名（写入 description，供小白定位） */
const FIELD_ZH: Record<string, string> = {
  "cpu.socket": "CPU 插槽",
  "cpu.memoryTypes": "CPU 支持的内存类型",
  "cpu.tdpW": "CPU 标称功耗（TDP）",
  "cpu.pl2W": "CPU 持续功耗上限（PL2）",
  "cpu.hasIgpu": "CPU 是否带核显",
  "mb.socket": "主板插槽",
  "mb.memoryType": "主板内存类型",
  "mb.memorySlots": "主板内存插槽数",
  "mb.formFactor": "主板板型",
  "mem.memoryType": "内存代际（DDR4/DDR5）",
  "mem.kitCount": "内存套装条数",
  "mem.totalCapacityGb": "内存总容量",
  "mem.variantKey": "内存具体型号（SKU）",
  "gpu.lengthMm": "显卡长度",
  "gpu.thicknessSlots": "显卡厚度（槽位数）",
  "gpu.powerConnectors": "显卡供电接口",
  "gpu.tdpW": "显卡功耗（TDP）",
  "psu.wattageW": "电源额定功率",
  "psu.connectors": "电源接口清单",
  "cooler.type": "散热器类型（风冷/水冷）",
  "cooler.heightMm": "风冷散热器高度",
  "cooler.radiatorSizeMm": "冷排规格",
  "cooler.supportedSockets": "散热器扣具支持列表",
  "cooler.tdpRatingW": "散热器解热能力",
  "case.maxGpuLengthMm": "机箱显卡限长",
  "case.maxCoolerHeightMm": "机箱散热器限高",
  "case.radiatorSupport": "机箱支持的冷排规格",
  "case.supportedFormFactors": "机箱支持的板型",
};

function fieldZh(path: string): string {
  return FIELD_ZH[path] ?? path;
}

/**
 * **字段专属**的「缺失补救话术」（T-0.7，2026-10-19）。
 *
 * 默认话术是「这是我们的数据缺口，会随后续数据版本补齐；你可先到品牌官网核对」——
 * 对绝大多数 `[req]` 字段成立。但 `cooler.tdpRatingW` 是个例外：
 *
 *   · 实测**全库 1082/1082 条都是 null**，而且官网补不到
 *     （规格表 0/22；CM/Corsair/NZXT 页面上的 `W` 其实是**风扇功耗** 0.96W 级）；
 *   · 第三方评测的"解热能力"是**条件依赖量**（随室温/风道/风扇转速/判据变化），
 *     拿它做 `rating >= pl2` 的确定性比较过不了 P3 —— 所以决策 D2 = ②「不引入数值」。
 *
 * 因此对这个字段说"会随后续数据版本补齐"是**假话**。正确做法是把缺口本身写成
 * **可执行的核实指引**（给动作，不给数字）：用户至少知道下一步该干什么。
 *
 * 🚨 这里**不新增 S 级违规**：缺数据是我们的缺口，不是用户配置的缺陷，
 * 不能混进 `violationGroups`（P5 + T-0.4 的语义划分）。
 */
const FIELD_SPECIFIC_REMEDIATION: Record<string, string> = {
  "cooler.tdpRatingW":
    "该散热器的解热能力我们未能核实（这类数据没有权威、可复现的来源，我们不做估算）。" +
    "请对照 CPU 的 PL2/PL1 功耗与机箱风道自行确认，或优先选散热规格标注明确的型号。",
};

const AUTHORITY_RANK: Record<string, number> = {
  "S1-official": 3,
  "S2-curated": 2,
  "S3-aggregator": 1,
  unknown: 0,
};

/** 该型号全部来源中的最高权威等级（省略 authority 视为 unknown，按最低处理——A5） */
function bestAuthorityRank(part: Part): number {
  let best = 0;
  for (const s of part.sources) {
    const rank = AUTHORITY_RANK[s.authority ?? "unknown"] ?? 0;
    if (rank > best) best = rank;
  }
  return best;
}

/**
 * 该字段的权威等级（契约 v1.7）：优先用 `part.specAuthority[field]`，
 * 缺省回退到 Part 级最高等级。
 *
 * 为什么必须字段级：同一条 Part 的 `lengthMm` 可能来自官网、`noiseDb` 来自聚合站。
 * 只看 Part 级来源，要么整条放过、要么整条判低权威。
 */
function fieldAuthorityRank(part: Part, field: string): number {
  const explicit = part.specAuthority?.[field];
  if (explicit !== undefined) return AUTHORITY_RANK[explicit] ?? 0;
  return bestAuthorityRank(part);
}

interface GapEntry {
  kind: CoverageGap["kind"];
  path: string;
  reason: "missing" | "userMissing" | "lowAuthority" | "conflict" | "absent" | "unmatched";
  rules: Set<string>;
  itemIndexes: Set<number>;
  extra: { categoryZh?: string; rawText?: string; unresolvedPartId?: string };
}

/**
 * 收集一份配置的全部 CoverageGap。
 * @param rules 传入与体检相同的规则集（通常为 derivedRules）。
 */
export function collectCoverageGaps(
  build: Build,
  resolved: ResolvedParts,
  rules: Rule[],
): CoverageGap[] {
  const entries = new Map<string, GapEntry>();
  const emit = (
    e: Omit<GapEntry, "rules" | "itemIndexes"> & { ruleId: string; itemIndex: number },
  ): void => {
    const key = `${e.kind}:${e.path}`;
    const cur = entries.get(key) ?? {
      ...e,
      rules: new Set<string>(),
      itemIndexes: new Set<number>(),
    };
    cur.rules.add(e.ruleId);
    if (e.itemIndex >= 0) cur.itemIndexes.add(e.itemIndex);
    entries.set(key, cur);
  };

  for (const rule of rules) {
    // 手工知识规则（manual）的依赖收集属 M1（requires 语义在 YAML schema 里定义）
    if (rule.kind !== "derived") continue;
    // T-0.2（契约 v1.5）：规则声明不适用 → 该规则在本配置上不参与缺口记账
    //（过滤的是「不适用」而非「数据缺失」，如水冷没有风冷高度概念）。
    // 适用性判定自身失败时按「可能适用」处理 —— 宁可多记一条缺口，绝不静默跳过（P5）。
    let applies = true;
    if (rule.appliesWhen) {
      try {
        applies = rule.appliesWhen(resolved);
      } catch {
        applies = true;
      }
    }
    if (!applies) continue;
    for (const req of rule.requires) {
      const dot = req.indexOf(".");
      if (dot <= 0) continue;
      const short = req.slice(0, dot);
      const category = SHORT_TO_CATEGORY[short];
      if (!category) continue;

      const part = resolved.byCategory[category];
      if (!part) {
        // 配置单里没有该品类（或型号未匹配）：规则无从取件 —— 这是用户侧的输入缺口（T-0.4）
        emit({
          kind: "partAbsent",
          path: req,
          reason: "absent",
          ruleId: rule.id,
          itemIndex: -1,
          extra: { categoryZh: CATEGORY_ZH[category] },
        });
        continue;
      }

      // 原始 JSON 值直读（不经类型）：specs 字段优先，其次 Part 自身字段（如 variantKey）
      const specsRec = part.specs as unknown as Record<string, unknown>;
      const partRec = part as unknown as Record<string, unknown>;
      const field = req.slice(dot + 1);
      const v = field in specsRec ? specsRec[field] : partRec[field];
      const itemIndex = resolved.byItemIndex.indexOf(part);

      // T11（契约 v1.8）：该字段多来源冲突 → 不出 H 级确定结论。
      // 冲突字段的值已在 resolveParts 里丢弃（规则会返回 null），这里补记缺口。
      if (rule.category === "H" && part.specConflicts?.includes(field) === true) {
        emit({
          kind: "specConflict",
          path: req,
          reason: "conflict",
          ruleId: rule.id,
          itemIndex,
          extra: {},
        });
        continue;
      }

      if (v === null || v === undefined) {
        // 声明规格的瞬时 Part（`declared:*`）缺字段是**用户未提供**，不是型号库缺数据；
        // 两类都必须进 CoverageGap，但措辞和补救方向不同（契约 v1.13）。
        const isDeclaredPart = part.id.startsWith("declared:");
        emit({
          kind: "specMissing",
          path: req,
          reason: isDeclaredPart ? "userMissing" : "missing",
          ruleId: rule.id,
          itemIndex,
          extra: {},
        });
      } else if (
        rule.category === "H" &&
        fieldAuthorityRank(part, field) <= AUTHORITY_RANK["S3-aggregator"]
      ) {
        emit({
          kind: "lowAuthoritySpec",
          path: req,
          reason: "lowAuthority",
          ruleId: rule.id,
          itemIndex,
          extra: {},
        });
      }
    }
  }

  // 未匹配/未解析的项（P5：绝不静默跳过）。
  // 两种情况都要记：① 未写型号（partId === null）② partId 在型号库中查不到
  //（陈旧 ID / 库更新 / 模型编造的 ID）—— 后者此前会被静默当作「已识别」。
  build.items.forEach((it, i) => {
    const unmatched = it.partId === null;
    if (!unmatched && resolved.byItemIndex[i] !== null) return;
    emit({
      kind: "unmatchedPart",
      path: `item[${i}]`,
      reason: "unmatched",
      ruleId: "(none)",
      itemIndex: i,
      extra: {
        rawText: it.rawText,
        categoryZh: CATEGORY_ZH[it.category as CoreCategory],
        ...(it.partId !== null ? { unresolvedPartId: it.partId } : {}),
      },
    });
  });

  // T-0.3：reason === "lowAuthority" 的条目（字段有值、但仅来自 S3/unknown 级来源）
  // 聚合为一条 lowAuthoritySpec —— 它们是同一件事的 N 次重复，不是 N 个独立问题。
  const ordered = [...entries.values()];
  const lowAuthority = ordered.filter((e) => e.reason === "lowAuthority");
  const out: CoverageGap[] = [];
  let aggregatedEmitted = false;
  for (const e of ordered) {
    if (e.reason !== "lowAuthority") {
      out.push(renderEntry(e));
    } else if (!aggregatedEmitted) {
      out.push(renderAggregatedLowAuthority(lowAuthority));
      aggregatedEmitted = true;
    }
  }
  return out;
}

/**
 * 把全部 lowAuthority 条目渲染成一条聚合缺口（T-0.3）。
 * description 必须列出全部受影响字段与规则名；affectedItemIndexes 取并集；
 * remediation 保留「到品牌官网核对」的指向（契约 §5.4 A4）。
 */
function renderAggregatedLowAuthority(entries: GapEntry[]): CoverageGap {
  const fields = entries.map((e) => `${fieldZh(e.path)}（${e.path}）`);
  const rules = new Set<string>();
  const itemIdx = new Set<number>();
  for (const e of entries) {
    for (const r of e.rules) rules.add(r);
    for (const i of e.itemIndexes) itemIdx.add(i);
  }
  return {
    kind: "lowAuthoritySpec",
    description:
      `以下 ${fields.length} 个规格字段有值，但仅来自 S3-aggregator/unknown 级来源，未经厂商官方核对` +
      `（涉及规则 ${[...rules].join("、")}）：${fields.join("、")}。`,
    affectedItemIndexes: [...itemIdx].sort((a, b) => a - b),
    remediation: "可到各配件品牌官网核对上述字段；如与聚合站数据不一致，以官网为准。",
  };
}

function renderEntry(e: GapEntry): CoverageGap {
  const zh = fieldZh(e.path);
  const ruleList = [...e.rules].filter((r) => r !== "(none)").join("、");
  const affected = [...e.itemIndexes];

  switch (e.reason) {
    case "missing":
      // specMissing：我们的数据缺口 → 补救方向是「我们补数据」，用户可顺带官网核对（契约 §8.1 语义表）
      return {
        kind: e.kind,
        description: `${zh}（${e.path}）未提供（插件不随包型号库）—— 规则 ${ruleList} 无法判定，已按「不猜」原则跳过。`,
        affectedItemIndexes: affected,
        remediation:
          FIELD_SPECIFIC_REMEDIATION[e.path] ??
          `请到品牌官网规格页核对「${zh}」，或向卖家确认后重新体检。`,
      };
    case "userMissing":
      return {
        kind: e.kind,
        description: `用户未提供${zh}（${e.path}）—— 规则 ${ruleList} 无法判定，已按「不猜」原则跳过。`,
        affectedItemIndexes: affected,
        remediation: `请在配置单中补充「${zh}」，或提供可核实的完整型号后重新体检。`,
      };
    case "absent":
      // partAbsent：用户侧输入缺口 → 补救方向是「用户补输入」（与 specMissing 相反）
      return {
        kind: e.kind,
        description: `未解析出${e.extra.categoryZh ?? "某品类"}的${zh}（${e.path}）：配置单未写该字段，也没有官网观测 —— 规则 ${ruleList} 跳过。`,
        affectedItemIndexes: affected,
        remediation: "配置单里补充该字段（或提供可核实的完整型号）后重新体检。",
      };
    case "conflict":
      // T11（契约 v1.8）：多来源取值不一致 → 不出 H 级确定结论
      return {
        kind: e.kind,
        description: `${zh}（${e.path}）的多个来源取值不一致 —— 规则 ${ruleList} 无法得出确定结论，已按「不猜」原则跳过。`,
        affectedItemIndexes: affected,
        remediation: "请以厂商官网规格页为准核对后再判断；在来源分歧消除前，本项不参与硬性结论。",
      };
    case "lowAuthority":
      // T-0.3 起该类条目在 collectCoverageGaps 中聚合，正常不可达；到这里的都是聚合逻辑的回归
      throw new Error(`lowAuthority 缺口应经聚合路径输出（T-0.3）：${e.path}`);
    case "unmatched": {
      const raw = e.extra.rawText ?? "";
      const hasProvidedModel = raw !== "" && !raw.startsWith("（原文缺失");
      const why = e.extra.unresolvedPartId
        ? `的型号标识 ${e.extra.unresolvedPartId} 无法核实（插件不随包型号库）`
        : hasProvidedModel
          ? "未提供官方参数（原文已写明型号）"
          : "配置单未写明具体型号";
      return {
        kind: "unmatchedPart",
        description: `第 ${affected[0] + 1} 项「${raw}」${why}，无法体检。`,
        affectedItemIndexes: affected,
        remediation: hasProvidedModel
          ? "向卖家确认该项的关键规格（见 mustClarify 话术）；型号本身已写明，不需要再问一遍。"
          : "向卖家索要该项的具体品牌与型号（见 mustClarify 话术）。",
      };
    }
  }
}
