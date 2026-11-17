/**
 * 手工知识规则的加载与编译（T-1.8，契约 §7.2）。
 *
 * ## 为什么 core 只接受「已解析的对象」而不自己读 YAML
 *
 * core 有一条硬约束：**零运行时依赖**（design/11 §2.3、§8）。YAML 解析需要第三方库，
 * 因此分工是：
 *  - **core（本文件）**：接收已解析的普通对象 → 校验 → 编译为可执行规则
 *  - **插件/工具层**：读文件 + YAML 解析（用 `yaml` 包）→ 交给 core
 *
 * 这样 core 仍可独立测试（测试直接喂对象），且不引入依赖。
 *
 * ## 加载即校验（fail fast）
 *
 * 手工规则是**知识**，写错的代价比派生规则高得多（它可能直接产出错误结论）。
 * 因此下列情况**一律加载期报错**，不允许静默通过：
 *  - 缺 `sources` 或为空 → **契约 §7.2 明令：无来源的手工规则不得合入**
 *  - `check` 语法错误 / 引用了未知品类
 *  - `when` 键不含 `.`（无法解析路径）
 *  - `id` 重复、`category`/`severity` 非法
 *  - 排序比较的右值不是数字（DSL 层已挡，这里再确认）
 *
 * ## 与派生规则的关系
 *
 * 编译产物实现**同一个** `DerivedRule` 形状（`kind` 仍为 `"derived"`），
 * 于是规则引擎与 `report/gaps.ts` 的缺口记账**无需改动**即可处理手工规则。
 *
 * 🚨 这是一个刻意的设计选择：契约 §7.2 定义了 `ManualRule`（带 `when`/`check`/`sources`），
 * 但引擎与缺口收集器只认 `DerivedRule` 的 `requires`/`evaluate`/`appliesWhen`。
 * 与其改契约或让引擎分叉出第二条执行路径（会带来「两种规则行为不一致」的风险），
 * 不如在**加载期**把 `ManualRule` 编译成等价的 `DerivedRule` —— 单一执行路径，行为必然一致。
 */

import type { Build, PlatformTable, ResolvedParts, RuleCategory, Severity, Violation } from "../../model/index.ts";
import type { DerivedRule, RuleOutcome } from "../../model/index.ts";
import { DslError, categoriesIn, categoriesInWhen, evaluateDsl, evaluateWhen, parseDsl, type DslNode } from "./dsl.ts";

/** 手工规则文件里的一条（契约 §7.2 的 `ManualRule`） */
export interface ManualRuleSpec {
  id: string;
  category: RuleCategory;
  severity: Severity;
  kind: "manual";
  /** 适用条件（声明式，多键为 AND） */
  when: Record<string, unknown>;
  /** 判定表达式（受限 DSL，见 dsl.ts） */
  check: string;
  message: string;
  advice: string;
  /** 🚨 知识来源，必填且非空 */
  sources: string[];
  updatedAt: string;
}

const VALID_CATEGORIES: readonly RuleCategory[] = ["H", "S", "P"];
const VALID_SEVERITIES: readonly Severity[] = ["error", "warning", "info"];

export class ManualRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManualRuleError";
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function requireString(obj: Record<string, unknown>, key: string, where: string): string {
  const v = obj[key];
  if (typeof v !== "string" || v.trim() === "") {
    throw new ManualRuleError(`${where}：字段 ${key} 必须是非空字符串（实际 ${JSON.stringify(v)}）`);
  }
  return v;
}

/**
 * 解析 YAML 文件的内容为 `ManualRuleSpec[]`。
 *
 * 接受两种形态：顶层数组，或 `{ rules: [...] }`（便于文件里写元信息）。
 * @param data 已解析的 YAML/JSON 内容（core 不做文件 IO）
 * @param origin 来源标识（文件名），仅用于错误信息定位
 */
export function parseManualRules(data: unknown, origin = "(inline)"): ManualRuleSpec[] {
  let list: unknown;
  if (Array.isArray(data)) list = data;
  else if (isRecord(data) && Array.isArray(data.rules)) list = data.rules;
  else throw new ManualRuleError(`${origin}：顶层必须是数组，或含 rules 数组的对象`);

  const out: ManualRuleSpec[] = [];
  const seen = new Set<string>();

  (list as unknown[]).forEach((raw, i) => {
    const where = `${origin} 第 ${i + 1} 条`;
    if (!isRecord(raw)) throw new ManualRuleError(`${where}：必须是对象`);

    const id = requireString(raw, "id", where);
    if (seen.has(id)) throw new ManualRuleError(`${where}：id 重复（${id}）`);
    seen.add(id);

    const category = raw.category;
    if (typeof category !== "string" || !VALID_CATEGORIES.includes(category as RuleCategory)) {
      throw new ManualRuleError(`${where}（${id}）：category 必须是 H/S/P，实际 ${JSON.stringify(category)}`);
    }
    const severity = raw.severity;
    if (typeof severity !== "string" || !VALID_SEVERITIES.includes(severity as Severity)) {
      throw new ManualRuleError(
        `${where}（${id}）：severity 必须是 error/warning/info，实际 ${JSON.stringify(severity)}`,
      );
    }
    if (raw.kind !== "manual") {
      throw new ManualRuleError(`${where}（${id}）：kind 必须是 "manual"，实际 ${JSON.stringify(raw.kind)}`);
    }

    // 🚨 契约 §7.2：无来源的手工规则不得合入
    if (!Array.isArray(raw.sources) || raw.sources.length === 0) {
      throw new ManualRuleError(
        `${where}（${id}）：sources 必须是非空数组 —— 手工知识规则没有权威来源不得合入（契约 §7.2）`,
      );
    }
    const sources = raw.sources.map((s, j) => {
      if (typeof s !== "string" || s.trim() === "") {
        throw new ManualRuleError(`${where}（${id}）：sources[${j}] 必须是非空字符串`);
      }
      return s;
    });

    if (!isRecord(raw.when)) {
      throw new ManualRuleError(`${where}（${id}）：when 必须是对象（可为空对象 = 恒适用）`);
    }
    for (const key of Object.keys(raw.when)) {
      if (!key.includes(".")) {
        throw new ManualRuleError(
          `${where}（${id}）：when 的键 "${key}" 不含 "."，无法解析为字段路径（应形如 gpu.powerConnectors）`,
        );
      }
    }

    const check = requireString(raw, "check", where);
    try {
      parseDsl(check); // 语法错误在此抛出（加载期失败，不留到运行期）
    } catch (err) {
      const msg = err instanceof DslError ? err.message : String(err);
      throw new ManualRuleError(`${where}（${id}）：check 表达式非法 —— ${msg}`);
    }

    // check 与 when 引用的品类都必须认识（防止拼错简称后规则永不生效）
    const checkSrc = raw.check as string;
    const referenced = new Set([...categoriesIn(parseDsl(checkSrc)), ...categoriesInWhen(raw.when)]);
    // platform.* 引用（T-1.7 平台知识表）同样算「已知引用」
    const usesPlatform =
      checkSrc.includes("platform.") || Object.keys(raw.when).some((k) => k.startsWith("platform."));
    if (referenced.size === 0 && !usesPlatform) {
      throw new ManualRuleError(
        `${where}（${id}）：check/when 未引用任何已知品类或平台字段 —— 规则永不生效，应视为写错`,
      );
    }

    out.push({
      id,
      category: category as RuleCategory,
      severity: severity as Severity,
      kind: "manual",
      when: raw.when,
      check,
      message: requireString(raw, "message", where),
      advice: requireString(raw, "advice", where),
      sources,
      updatedAt: requireString(raw, "updatedAt", where),
    });
  });

  return out;
}

/**
 * 把手工规则编译为可执行的 `DerivedRule`（单一执行路径，见文件头说明）。
 *
 * - `when` → `appliesWhen`
 * - `check` → `evaluate`（命中时产出违规；未命中返回 null）
 * - `requires` 由 `check` + `when` 引用的品类推导（仅用于文档/审计展示，不参与缺口记账）
 */
export function compileManualRule(spec: ManualRuleSpec, platformTable?: PlatformTable): DerivedRule {
  const checkNode: DslNode = parseDsl(spec.check);
  const referenced = new Set([...categoriesIn(checkNode), ...categoriesInWhen(spec.when)]);
  const requires = [...referenced].map((c) => `${shortOf(c)}.*`);

  return {
    id: spec.id,
    category: spec.category,
    severity: spec.severity,
    kind: "derived", // 编译为派生规则的形状 → 引擎与缺口收集器无需改动
    requires,
    appliesWhen: (parts: ResolvedParts) => {
      // when 为空对象 = 恒适用
      if (Object.keys(spec.when).length === 0) return true;
      return evaluateWhen(spec.when, parts, platformTable);
    },
    evaluate: (build: Build, parts: ResolvedParts) => {
      const hit = evaluateDsl(checkNode, parts, platformTable);
      if (!hit) return null;
      return { subjectItemIndexes: subjectIndexes(build, referenced) } satisfies RuleOutcome;
    },
    message: spec.message,
    advice: spec.advice,
    updatedAt: spec.updatedAt,
  };
}

/** 品类名 → 简称（与 dsl.ts 的 SHORT_TO_CATEGORY 反向） */
function shortOf(category: string): string {
  switch (category) {
    case "motherboard":
      return "mb";
    case "memory":
      return "mem";
    default:
      return category;
  }
}

/**
 * 命中时定位到哪些配置单项。
 *
 * 取规则引用到的品类在配置单里的全部条目下标 —— 手工规则多为「跨品类关系」
 * （如 12V-2x6 转接同时涉及显卡与电源），只指一个会让用户不知道另一件也要看。
 */
function subjectIndexes(build: Build, categories: Set<string>): number[] {
  const idx: number[] = [];
  build.items.forEach((it, i) => {
    if (categories.has(it.category)) idx.push(i);
  });
  return idx;
}

/** 加载 + 编译：一步到位（调用方拿到即可直接交给 `evaluateRules`） */
export function loadManualRules(
  data: unknown,
  origin = "(inline)",
  platformTable?: PlatformTable,
): DerivedRule[] {
  return parseManualRules(data, origin).map((spec) => compileManualRule(spec, platformTable));
}

/** 供审计/展示：规则的来源清单 */
export function manualRuleSources(rules: readonly ManualRuleSpec[]): Array<{ id: string; sources: string[] }> {
  return rules.map((r) => ({ id: r.id, sources: r.sources }));
}

/** 便捷：把违规数组过滤出某条手工规则的命中（测试用） */
export function violationsOf(violations: readonly Violation[], ruleId: string): Violation[] {
  return violations.filter((v) => v.ruleId === ruleId);
}
