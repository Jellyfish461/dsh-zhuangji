/**
 * T-1.8：手工知识规则加载器 —— YAML → 可执行规则（含 DSL 与 sources 强制）。
 *
 * 验收（任务清单 T-1.8）：
 *  ① 加载器能读 YAML 并产出可求值的规则
 *  ② 缺 `sources` 的规则**加载即报错**
 *  ③ 用一条样例规则跑通「加载 → 求值 → 产出 Violation」，并有测试覆盖
 *
 * 另覆盖：契约 §7.2 的「无来源的手工规则不得合入」、DSL 语法错误在加载期就失败。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import type { Build, Catalog, Part, ResolvedParts } from "../src/model/index.ts";
import { evaluateRules } from "../src/rules/engine.ts";
import { derivedRules } from "../src/rules/derived/index.ts";
import {
  ManualRuleError,
  loadManualRules,
  parseManualRules,
  compileManualRule,
} from "../src/rules/manual/loader.ts";
import {
  categoriesIn,
  DslError,
  evaluateDsl,
  parseDsl,
  resolvePath,
} from "../src/rules/manual/dsl.ts";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url))); // packages/core
const TS = "2026-10-14T12:00:00+08:00";

// ------------------------------------------------------------------ 测试夹具

/**
 * 构造测试用 Part。
 *
 * 🚨 `specs` 的入参类型刻意放宽为 `Record<string, unknown>`：契约 v1.3 明确
 * 「所有可缺失字段在类型上是 `T`，但**运行时可能是 null**」（规则层必须自己做 null 检查）。
 * 若这里用严格的 `Part["specs"]`，就写不出「字段为 null」这种**真实存在**的库数据形态，
 * 测试也就无法覆盖 P5 要求的缺值路径。
 */
function part(over: {
  id: string;
  category: Part["category"];
  variantKey?: string;
  specs: Record<string, unknown>;
}): Part {
  return {
    variantKey: over.variantKey ?? `${over.category}:test:${over.id}`,
    brand: "Test",
    brandKey: "test",
    model: over.id,
    modelKey: over.id,
    aliases: [],
    lifecycle: "current",
    releaseYear: 2025,
    evidenceIds: [],
    sources: [],
    updatedAt: TS,
    ...over,
  } as unknown as Part;
}

function resolved(...parts: Part[]): ResolvedParts {
  const byItemIndex: Array<Part | null> = parts;
  const byCategory: Partial<Record<string, Part>> = {};
  for (const p of parts) byCategory[p.category] = p;
  return { byItemIndex, byCategory: byCategory as ResolvedParts["byCategory"] };
}

function buildOf(...parts: Part[]): Build {
  return {
    id: "t",
    items: parts.map((p) => ({
      category: p.category,
      quantity: 1,
      partId: p.id,
      rawText: p.model,
      matchConfidence: "exact" as const,
      matchCandidates: [],
      priceCents: null,
      priceRefs: [],
    })),
    knownTotalCents: 0,
    totalIsComplete: false,
    budgetStatus: "unknown",
    origin: { kind: "userText", rawText: "t", label: null },
    createdAt: TS,
  };
}

const ctx = {
  requirement: null,
  platformTable: { version: "none", platforms: {} },
  now: TS,
  catalog: {
    version: "t",
    updatedAt: TS,
    parts: [],
    byId: new Map(),
    byVariantKey: new Map(),
  } as Catalog,
  rules: [],
  evidence: [],
  pricing: [],
};

/** 一条合法的最小规则（用于各用例覆写字段） */
const BASE_RULE = {
  id: "test.rule",
  kind: "manual",
  category: "S",
  severity: "warning",
  when: { "gpu.powerConnectors": "$exists" },
  check: "gpu.vramGb == 16",
  message: "测试消息 {a}",
  advice: "测试建议",
  sources: ["https://example.com/authoritative-source"],
  updatedAt: TS,
};

// ------------------------------------------------------------------ ① 能读 YAML 并产出可求值的规则

describe("T-1.8 验收 1：加载器能读 YAML 并产出可求值的规则", () => {
  it("真实规则文件（data/manual-rules/psu.yaml）可加载", () => {
    const text = readFileSync(path.join(ROOT, "data", "manual-rules", "psu.yaml"), "utf8");
    const rules = loadManualRules(parseYaml(text), "psu.yaml");
    expect(rules.length).toBeGreaterThan(0);
    const r = rules.find((x) => x.id === "psu.connector.adapter-risk");
    expect(r, "应含 T-4.6 的 12V-2x6 转接规则").toBeDefined();
    expect(r?.category).toBe("S");
    expect(r?.severity).toBe("warning");
  });

  it("顶层数组与 { rules: [...] } 两种形态都接受", () => {
    const asArray = parseManualRules([BASE_RULE]);
    const asObject = parseManualRules({ rules: [BASE_RULE], note: "元信息" });
    expect(asArray).toHaveLength(1);
    expect(asObject).toHaveLength(1);
  });

  it("空列表是合法输入（v1.0 允许还没有手工规则）", () => {
    expect(parseManualRules([])).toEqual([]);
    expect(parseManualRules({ rules: [] })).toEqual([]);
  });
});

// ------------------------------------------------------------------ ② sources 强制

describe("T-1.8 验收 2：缺 sources 加载即报错（契约 §7.2）", () => {
  it("完全没有 sources 字段 → 报错", () => {
    const { sources: _omit, ...noSources } = BASE_RULE;
    expect(() => parseManualRules([noSources])).toThrow(ManualRuleError);
    expect(() => parseManualRules([noSources])).toThrow(/sources/);
  });

  it("sources 为空数组 → 报错", () => {
    expect(() => parseManualRules([{ ...BASE_RULE, sources: [] }])).toThrow(/sources/);
  });

  it("sources 含空字符串 → 报错", () => {
    expect(() => parseManualRules([{ ...BASE_RULE, sources: ["  "] }])).toThrow(/sources\[0\]/);
  });

  it("错误信息里带规则 id 与来源文件名（便于定位）", () => {
    const { sources: _omit, ...noSources } = BASE_RULE;
    expect(() => parseManualRules([noSources], "psu.yaml")).toThrow(/psu\.yaml/);
    expect(() => parseManualRules([noSources], "psu.yaml")).toThrow(/test\.rule/);
  });
});

// ------------------------------------------------------------------ ③ 加载 → 求值 → 产出 Violation

describe("T-1.8 验收 3：样例规则跑通「加载 → 求值 → 产出 Violation」", () => {
  const gpu16pin = part({
    id: "gpu-a",
    category: "gpu",
    specs: {
      kind: "gpu",
      chipset: "RTX 5090",
      vramGb: 32,
      vramType: "GDDR7",
      lengthMm: 300,
      thicknessSlots: 3,
      powerConnectors: ["12V-2x6 x 1"],
      tdpW: 575,
      peakPowerW: null,
      pcieVersion: 5,
      pcieLanes: 16,
    },
  });
  const psuOnly8pin = part({
    id: "psu-a",
    category: "psu",
    specs: {
      kind: "psu",
      wattageW: 850,
      efficiency: "80Plus Gold",
      modular: "full",
      lengthMm: 150,
      connectors: ["8pin x 4", "EPS8pin x 1"],
      atxVersion: "ATX 3.0",
    },
  });
  const psuNative = part({
    id: "psu-b",
    category: "psu",
    specs: {
      kind: "psu",
      wattageW: 850,
      efficiency: "80Plus Gold",
      modular: "full",
      lengthMm: 150,
      connectors: ["12VHPWR x 1", "8pin x 2"],
      atxVersion: "ATX 3.1",
    },
  });

  it("命中：12V-2x6 显卡 + 仅 8pin 电源 → 产出 S 级违规", () => {
    const rules = loadManualRules(
      [
        {
          ...BASE_RULE,
          id: "psu.adapter-risk-test",
          when: { "gpu.powerConnectors": "$exists" },
          check:
            "gpu.powerConnectors containsLike ['12V-2x6', '12VHPWR'] and not (psu.connectors containsLike ['12V-2x6', '12VHPWR'])",
          message: "需转接供电",
          advice: "请完全插入并遵循厂商指引",
        },
      ],
      "test.yaml",
    );
    const build = buildOf(gpu16pin, psuOnly8pin);
    const violations = evaluateRules(build, resolved(gpu16pin, psuOnly8pin), rules, ctx);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.ruleId).toBe("psu.adapter-risk-test");
    expect(violations[0]?.severity).toBe("warning");
    expect(violations[0]?.category).toBe("S");
    // 跨品类规则应同时指向显卡与电源两项
    expect(violations[0]?.subjectItemIndexes).toEqual([0, 1]);
  });

  it("不命中：电源有原生 12VHPWR → 无违规", () => {
    const rules = loadManualRules([
      {
        ...BASE_RULE,
        check:
          "gpu.powerConnectors containsLike ['12V-2x6'] and not (psu.connectors containsLike ['12VHPWR'])",
      },
    ]);
    const build = buildOf(gpu16pin, psuNative);
    expect(evaluateRules(build, resolved(gpu16pin, psuNative), rules, ctx)).toHaveLength(0);
  });

  it("不命中：普通 8pin 显卡（不涉及 12V 高压接口）→ 无违规", () => {
    const gpu8pin = part({
      id: "gpu-b",
      category: "gpu",
      specs: {
        kind: "gpu",
        chipset: "RTX 4060",
        vramGb: 8,
        vramType: "GDDR6",
        lengthMm: 200,
        thicknessSlots: 2,
        powerConnectors: ["8pin x 1"],
        tdpW: 115,
        peakPowerW: null,
        pcieVersion: 4,
        pcieLanes: 8,
      },
    });
    const rules = loadManualRules([
      {
        ...BASE_RULE,
        check: "gpu.powerConnectors containsLike ['12V-2x6', '12VHPWR']",
      },
    ]);
    const build = buildOf(gpu8pin, psuOnly8pin);
    expect(evaluateRules(build, resolved(gpu8pin, psuOnly8pin), rules, ctx)).toHaveLength(0);
  });

  it("与派生规则共用同一份规则集时不冲突（引擎单一执行路径）", () => {
    const manual = loadManualRules([
      { ...BASE_RULE, check: "gpu.powerConnectors containsLike ['12V-2x6']" },
    ]);
    const all = [...derivedRules, ...manual];
    const build = buildOf(gpu16pin, psuOnly8pin);
    // 不应抛错，且手工规则命中
    const violations = evaluateRules(build, resolved(gpu16pin, psuOnly8pin), all, ctx);
    expect(violations.some((v) => v.ruleId === "test.rule")).toBe(true);
  });
});

// ------------------------------------------------------------------ DSL 语法与静态校验

describe("T-1.8 补充：DSL 语法错误在加载期失败（不留到运行期）", () => {
  it("语法错误 → ManualRuleError", () => {
    expect(() =>
      parseManualRules([{ ...BASE_RULE, check: "gpu.powerConnectors contains" }]),
    ).toThrow(ManualRuleError);
  });

  it("未闭合的括号/字符串 → 报错", () => {
    expect(() => parseDsl("(gpu.x contains 'a'")).toThrow(DslError);
    expect(() => parseDsl("gpu.x contains 'a")).toThrow(DslError);
  });

  it("排序比较的右值必须是数字 → 静态拦下", () => {
    expect(() => parseDsl("psu.wattageW > '750'")).toThrow(/必须是数字/);
    expect(() => parseDsl("psu.wattageW > 750")).not.toThrow();
  });

  it("未知操作符 → 报错", () => {
    expect(() => parseDsl("gpu.x like 'a'")).toThrow(DslError);
  });

  it("when 的键不含 . → 报错（否则路径永远解析不出）", () => {
    expect(() => parseManualRules([{ ...BASE_RULE, when: { connectors: "$exists" } }])).toThrow(
      /不含 "\."/,
    );
  });

  it("check/when 未引用任何已知品类 → 报错（拼错简称会让规则永不生效）", () => {
    expect(() =>
      parseManualRules([{ ...BASE_RULE, when: {}, check: "foo.bar contains 'x'" }]),
    ).toThrow(/未引用任何已知品类/);
  });

  it("id 重复 → 报错", () => {
    expect(() => parseManualRules([BASE_RULE, BASE_RULE])).toThrow(/id 重复/);
  });

  it("category 非法 → 报错", () => {
    expect(() => parseManualRules([{ ...BASE_RULE, category: "X" }])).toThrow(/category/);
  });
});

// ------------------------------------------------------------------ 路径解析与求值语义

describe("T-1.8 补充：路径解析与缺值语义（P5）", () => {
  const gpu = part({
    id: "gpu-c",
    category: "gpu",
    variantKey: "gpu:test:gpu-c:16g",
    specs: {
      kind: "gpu",
      chipset: "RTX 5070",
      vramGb: 16,
      vramType: "GDDR7",
      lengthMm: 250,
      thicknessSlots: 2,
      powerConnectors: ["12V-2x6 x 1"],
      tdpW: 250,
      peakPowerW: null,
      pcieVersion: 5,
      pcieLanes: 16,
    },
  });

  it("specs 字段与 Part 自身字段都能取到", () => {
    expect(resolvePath("gpu.vramGb", resolved(gpu))).toBe(16);
    expect(resolvePath("gpu.variantKey", resolved(gpu))).toBe("gpu:test:gpu-c:16g");
    expect(resolvePath("gpu.specs.vramGb", resolved(gpu))).toBe(16); // 显式 specs 前缀
  });

  it("品类未匹配 → undefined（后续求值为 false，不抛错）", () => {
    expect(resolvePath("gpu.vramGb", resolved())).toBeUndefined();
    expect(evaluateDsl(parseDsl("gpu.vramGb == 16"), resolved())).toBe(false);
  });

  it("字段为 null → 谓词为 false（不猜）", () => {
    const noPeak = part({
      id: "p",
      category: "psu",
      specs: {
        kind: "psu",
        wattageW: 750,
        efficiency: null,
        modular: null,
        lengthMm: null,
        connectors: null,
        atxVersion: null,
      },
    });
    expect(evaluateDsl(parseDsl("psu.connectors contains 'x'"), resolved(noPeak))).toBe(false);
    expect(evaluateDsl(parseDsl("psu.connectors missing"), resolved(noPeak))).toBe(true);
  });

  it("exists 语义：空数组视为缺失（与 catalog 的 [req] 判定一致）", () => {
    const empty = part({
      id: "e",
      category: "psu",
      specs: {
        kind: "psu",
        wattageW: 750,
        efficiency: null,
        modular: null,
        lengthMm: null,
        connectors: [],
        atxVersion: null,
      },
    });
    expect(evaluateDsl(parseDsl("psu.connectors exists"), resolved(empty))).toBe(false);
    expect(evaluateDsl(parseDsl("psu.connectors missing"), resolved(empty))).toBe(true);
  });

  it("类型不匹配 → false（不抛错）：对数组用 > 比较", () => {
    expect(evaluateDsl(parseDsl("gpu.powerConnectors > 100"), resolved(gpu))).toBe(false);
  });

  it("逻辑组合：and / or / not / 括号 优先级正确", () => {
    const parts = resolved(gpu);
    expect(evaluateDsl(parseDsl("gpu.vramGb == 16 and gpu.tdpW == 250"), parts)).toBe(true);
    expect(evaluateDsl(parseDsl("gpu.vramGb == 8 or gpu.tdpW == 250"), parts)).toBe(true);
    expect(evaluateDsl(parseDsl("not (gpu.vramGb == 8 or gpu.tdpW == 1)"), parts)).toBe(true);
    expect(
      evaluateDsl(parseDsl("(gpu.vramGb == 16 or gpu.tdpW == 1) and gpu.lengthMm == 250"), parts),
    ).toBe(true);
    // not 优先级高于 and：not a and b == (not a) and b
    expect(evaluateDsl(parseDsl("not gpu.vramGb == 8 and gpu.tdpW == 250"), parts)).toBe(true);
  });

  it("containsLike 子串匹配（为「类型 + 数量」格式而设）", () => {
    const types = gpu.specs.kind === "gpu" ? gpu.specs.powerConnectors : [];
    expect(types).toEqual(["12V-2x6 x 1"]);
    expect(
      evaluateDsl(parseDsl("gpu.powerConnectors containsLike ['12V-2x6']"), resolved(gpu)),
    ).toBe(true);
    // 精确相等则匹配不上（这正是 containsLike 存在的理由）
    expect(evaluateDsl(parseDsl("gpu.powerConnectors contains '12V-2x6'"), resolved(gpu))).toBe(
      false,
    );
  });

  it("categoriesIn 能推出规则引用的品类（用于定位 subjectItemIndexes）", () => {
    const node = parseDsl("gpu.vramGb == 16 and psu.wattageW > 500");
    expect([...categoriesIn(node)].sort()).toEqual(["gpu", "psu"]);
  });
});

// ------------------------------------------------------------------ when（适用性）

describe("T-1.8 补充：when 适用性判定", () => {
  const gpu = part({
    id: "g",
    category: "gpu",
    specs: {
      kind: "gpu",
      chipset: "RTX 5070",
      vramGb: 16,
      vramType: "GDDR7",
      lengthMm: 250,
      thicknessSlots: 2,
      powerConnectors: ["8pin x 1"],
      tdpW: 250,
      peakPowerW: null,
      pcieVersion: 5,
      pcieLanes: 16,
    },
  });

  it("不适用时 evaluate 不产出违规（appliesWhen 生效）", () => {
    const rule = compileManualRule({
      ...BASE_RULE,
      when: { "gpu.vramGb": 99 }, // 库里是 16 → 不适用
      check: "gpu.vramGb == 16",
    } as never);
    const build = buildOf(gpu);
    expect(evaluateRules(build, resolved(gpu), [rule], ctx)).toHaveLength(0);
  });

  it("适用时正常求值", () => {
    const rule = compileManualRule({
      ...BASE_RULE,
      when: { "gpu.vramGb": 16 },
      check: "gpu.vramGb == 16",
    } as never);
    const build = buildOf(gpu);
    expect(evaluateRules(build, resolved(gpu), [rule], ctx)).toHaveLength(1);
  });

  it("when 空对象 = 恒适用", () => {
    const rule = compileManualRule({ ...BASE_RULE, when: {}, check: "gpu.vramGb == 16" } as never);
    const build = buildOf(gpu);
    expect(evaluateRules(build, resolved(gpu), [rule], ctx)).toHaveLength(1);
  });

  it("when 支持数组成员判定（数组值 = in）", () => {
    const rule = compileManualRule({
      ...BASE_RULE,
      when: { "gpu.vramGb": [8, 16] },
      check: "gpu.vramGb == 16",
    } as never);
    const build = buildOf(gpu);
    expect(evaluateRules(build, resolved(gpu), [rule], ctx)).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ 真实规则文件的端到端

describe("T-1.8 补充：真实 psu.yaml 端到端", () => {
  it("对「12V-2x6 显卡 + 仅 8pin 电源」命中（用真实规则文件，非测试内联）", () => {
    const text = readFileSync(path.join(ROOT, "data", "manual-rules", "psu.yaml"), "utf8");
    const rules = loadManualRules(parseYaml(text), "psu.yaml");

    const gpu = part({
      id: "gpu-real",
      category: "gpu",
      specs: {
        kind: "gpu",
        chipset: "RTX 5090",
        vramGb: 32,
        vramType: "GDDR7",
        lengthMm: 304,
        thicknessSlots: 3,
        powerConnectors: ["12V-2x6 x 1"],
        tdpW: 575,
        peakPowerW: null,
        pcieVersion: 5,
        pcieLanes: 16,
      },
    });
    const psu8pin = part({
      id: "psu-real",
      category: "psu",
      specs: {
        kind: "psu",
        wattageW: 1000,
        efficiency: "80Plus Gold",
        modular: "full",
        lengthMm: 150,
        connectors: ["8pin x 6", "EPS8pin x 2"],
        atxVersion: "ATX 3.0",
      },
    });

    const build = buildOf(gpu, psu8pin);
    const violations = evaluateRules(build, resolved(gpu, psu8pin), rules, ctx);
    expect(violations.map((v) => v.ruleId)).toContain("psu.connector.adapter-risk");
    // 语义已按可核实来源收窄：不得声称「转接是已知热风险点」
    const v = violations.find((x) => x.ruleId === "psu.connector.adapter-risk");
    expect(v?.message).not.toContain("热风险");
    expect(v?.advice).toContain("完全插入");
    // 必附来源（验收要求 sources 非空）
    const spec = parseManualRules(parseYaml(text), "psu.yaml").find(
      (r) => r.id === "psu.connector.adapter-risk",
    );
    expect(spec?.sources.length).toBeGreaterThanOrEqual(4);
  });

  it("对「12V-2x6 显卡 + 原生 12V-2x6 电源」不命中", () => {
    const text = readFileSync(path.join(ROOT, "data", "manual-rules", "psu.yaml"), "utf8");
    const rules = loadManualRules(parseYaml(text), "psu.yaml");
    const gpu = part({
      id: "gpu-r2",
      category: "gpu",
      specs: {
        kind: "gpu",
        chipset: "RTX 5090",
        vramGb: 32,
        vramType: "GDDR7",
        lengthMm: 304,
        thicknessSlots: 3,
        powerConnectors: ["12V-2x6 x 1"],
        tdpW: 575,
        peakPowerW: null,
        pcieVersion: 5,
        pcieLanes: 16,
      },
    });
    const psuNative = part({
      id: "psu-r2",
      category: "psu",
      specs: {
        kind: "psu",
        wattageW: 1000,
        efficiency: "80Plus Gold",
        modular: "full",
        lengthMm: 150,
        connectors: ["12V-2x6 x 1", "8pin x 2"],
        atxVersion: "ATX 3.1",
      },
    });
    const build = buildOf(gpu, psuNative);
    const violations = evaluateRules(build, resolved(gpu, psuNative), rules, ctx);
    expect(violations.map((v) => v.ruleId)).not.toContain("psu.connector.adapter-risk");
  });
});

// ------------------------------------------------------------------ 字段守卫（防「拼错字段名 → 规则永不生效」）

describe("T-1.8 补充：规则引用的字段必须在（真实的）型号库中确实存在", () => {
  /**
   * 🚨 为什么需要这条守卫（来自开发中实测踩坑）
   *
   * 我在写测试夹具时把 `gpu.powerConnectors` 误写成 `gpu.connectors` ——
   * 规则语法完全合法、加载也不报错，但 `resolvePath` 永远返回 undefined →
   * **规则永远不会命中，且没有任何提示**。
   *
   * 手工规则是知识，静默失效的代价比报错大得多，因此用真实型号库做守卫：
   * 规则的每个字段路径，必须在库中**至少一个**该品类条目上真实存在。
   *
   * 用真实库而非手维护字段清单，是因为清单会与契约漂移（而库是构建产物，必然同步）。
   */
  const REAL_CATALOG = path.join(ROOT, "test", "fixtures", "catalog-profile-test");

  /** 从 DSL 表达式里取出全部字段路径（`gpu.powerConnectors` 形式） */
  function pathsInDsl(src: string): string[] {
    const out = new Set<string>();
    // 谓词形如 `<path> <op> ...`：路径 = 标识符.标识符
    for (const m of src.matchAll(/\b([a-z]{2,7}\.[A-Za-z][A-Za-z0-9_]*)\b/g)) {
      out.add(m[1] as string);
    }
    return [...out];
  }

  it("psu.yaml 的每个字段路径都能在真实库的对应品类上找到", async () => {
    const { loadCatalog } = await import("../src/catalog/index.ts");
    const catalog = await loadCatalog(REAL_CATALOG);

    const text = readFileSync(path.join(ROOT, "data", "manual-rules", "psu.yaml"), "utf8");
    const specs = parseManualRules(parseYaml(text), "psu.yaml");

    const SHORT: Record<string, string> = {
      cpu: "cpu",
      mb: "motherboard",
      mem: "memory",
      gpu: "gpu",
      psu: "psu",
      cooler: "cooler",
      case: "case",
      storage: "storage",
    };

    const problems: string[] = [];
    for (const spec of specs) {
      const paths = [...pathsInDsl(spec.check), ...Object.keys(spec.when)];
      for (const p of paths) {
        const dot = p.indexOf(".");
        const category = SHORT[p.slice(0, dot)];
        const field = p.slice(dot + 1).replace(/^specs\./, "");
        if (category === undefined) {
          problems.push(`${spec.id}：未知品类简称 ${p.slice(0, dot)}`);
          continue;
        }
        const candidates = catalog.parts.filter((x) => x.category === category);
        if (candidates.length === 0) {
          problems.push(`${spec.id}：库中没有 ${category} 品类条目，无法校验 ${p}`);
          continue;
        }
        const exists = candidates.some(
          (x) =>
            Object.prototype.hasOwnProperty.call(x.specs as object, field) ||
            Object.prototype.hasOwnProperty.call(x, field),
        );
        if (!exists) {
          problems.push(
            `${spec.id}：字段 ${p} 在库中 ${category} 的任何条目上都不存在（疑似拼错 → 规则将永不生效）`,
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
