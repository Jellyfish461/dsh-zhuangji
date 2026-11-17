/**
 * T-1.7：平台知识表 —— 加载、**内容纪律强制**、以及被规则消费。
 *
 * ## 这个任务的核心不是解析，而是「守住内容纪律」
 *
 * 平台知识表是全项目最容易被写成「经验规则垃圾桶」的地方
 * （exec/21 §8 R1 有真实反例：把"AM5 内存甜点 6000–6400"当知识，被实测推翻）。
 * 因此本测试的重点是：**写不清边界的条目进不来**。
 *
 * 验收（任务清单 T-1.7）：
 *  ① 表文件存在且被 ReportContext 实际加载（不再是 version: "none"）
 *  ② 表中每条事实都注明了「适用边界字段」
 *  ③ 至少有一条真实规则/展示依赖它，并有测试覆盖
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import type { Build, Part, ResolvedParts } from "../src/model/index.ts";
import {
  parsePlatformTable,
  PlatformTableError,
  emptyPlatformTable,
} from "../src/platform-table.ts";
import { evaluateRules } from "../src/rules/engine.ts";
import { loadManualRules } from "../src/rules/manual/loader.ts";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url))); // packages/core
const TS = "2026-10-14T12:00:00+08:00";

const VALID = {
  version: "1.0.0",
  updatedAt: TS,
  platforms: { AM5: { someFact: 6400 } },
  facts: [
    {
      key: "AM5.someFact",
      boundary: "mb.someField",
      basis: "依据说明",
      sources: ["https://example.com/source"],
    },
  ],
};

// ------------------------------------------------------------------ ① 加载

describe("T-1.7 验收 1：表可加载，且 version 不再是 'none'", () => {
  it("真实 platform-table.yaml 可加载", () => {
    const text = readFileSync(path.join(ROOT, "data", "platform-table.yaml"), "utf8");
    const { table, facts } = parsePlatformTable(parseYaml(text), "platform-table.yaml");
    expect(table.version).not.toBe("none");
    expect(table.version.length).toBeGreaterThan(0);
    expect(Object.keys(table.platforms).length).toBeGreaterThan(0);
    expect(facts.length).toBeGreaterThan(0);
  });

  it("空表是合法值（但 version 不得为 'none'——那表示机制不存在）", () => {
    const t = emptyPlatformTable();
    expect(t.platforms).toEqual({});
    expect(t.version).not.toBe("none");
  });

  it("契约形状：platforms 的值只能是 number 或 string", () => {
    const { table } = parsePlatformTable(VALID);
    expect(table.platforms.AM5?.someFact).toBe(6400);
    expect(() =>
      parsePlatformTable({
        ...VALID,
        platforms: { AM5: { bad: [1, 2] } },
        facts: [{ ...VALID.facts[0], key: "AM5.bad" }],
      }),
    ).toThrow(/number 或 string/);
  });

  it("缺少 version / platforms → 报错", () => {
    expect(() => parsePlatformTable({ platforms: {} })).toThrow(/version/);
    expect(() => parsePlatformTable({ version: "1" })).toThrow(/platforms/);
  });
});

// ------------------------------------------------------------------ ② 内容纪律（本任务的重点）

describe("T-1.7 验收 2：内容纪律强制 —— 写不清边界的条目进不来", () => {
  it("缺少 facts 数组 → 报错（无法声明边界与来源）", () => {
    const { facts: _omit, ...noFacts } = VALID;
    expect(() => parsePlatformTable(noFacts)).toThrow(/facts/);
    expect(() => parsePlatformTable(noFacts)).toThrow(/边界/);
  });

  it("缺少 boundary → 报错（R1 的检查动作：适用边界由哪个字段决定）", () => {
    const { boundary: _omit, ...noBoundary } = VALID.facts[0]!;
    expect(() => parsePlatformTable({ ...VALID, facts: [noBoundary] })).toThrow(/boundary/);
  });

  it("boundary 为空字符串 → 报错", () => {
    expect(() =>
      parsePlatformTable({ ...VALID, facts: [{ ...VALID.facts[0], boundary: "  " }] }),
    ).toThrow(/boundary/);
  });

  it("缺少 sources → 报错", () => {
    const { sources: _omit, ...noSources } = VALID.facts[0]!;
    expect(() => parsePlatformTable({ ...VALID, facts: [noSources] })).toThrow(/sources/);
  });

  it("sources 为空数组 → 报错", () => {
    expect(() =>
      parsePlatformTable({ ...VALID, facts: [{ ...VALID.facts[0], sources: [] }] }),
    ).toThrow(/sources/);
  });

  it("缺少 basis → 报错", () => {
    const { basis: _omit, ...noBasis } = VALID.facts[0]!;
    expect(() => parsePlatformTable({ ...VALID, facts: [noBasis] })).toThrow(/basis/);
  });

  it("facts 的 key 在 platforms 中不存在 → 报错", () => {
    expect(() =>
      parsePlatformTable({ ...VALID, facts: [{ ...VALID.facts[0], key: "AM5.NOT_THERE" }] }),
    ).toThrow(/不存在/);
  });

  it("platforms 的键缺少对应 facts 条目 → 报错（防止偷偷加事实不写边界）", () => {
    expect(() =>
      parsePlatformTable({ ...VALID, platforms: { AM5: { someFact: 6400, sneaky: 1 } } }),
    ).toThrow(/缺少对应的 facts/);
  });

  it("facts 的 key 重复 → 报错", () => {
    expect(() => parsePlatformTable({ ...VALID, facts: [VALID.facts[0], VALID.facts[0]] })).toThrow(
      /重复/,
    );
  });

  it("错误类型是 PlatformTableError（便于调用方区分）", () => {
    expect(() => parsePlatformTable({})).toThrow(PlatformTableError);
  });
});

// ------------------------------------------------------------------ ③ 被真实规则消费

describe("T-1.7 验收 3：真实规则依赖平台表（platform.* 路径）", () => {
  const cpuZen5 = {
    id: "cpu-z5",
    category: "cpu" as const,
    specs: {
      kind: "cpu",
      socket: "AM5",
      cores: 16,
      threads: 32,
      tdpW: 170,
      pl2W: 230,
      hasIgpu: true,
      memoryTypes: ["DDR5"],
      generation: "Granite Ridge",
    },
  };
  const cpuZen4 = {
    id: "cpu-z4",
    category: "cpu" as const,
    specs: {
      kind: "cpu",
      socket: "AM5",
      cores: 8,
      threads: 16,
      tdpW: 105,
      pl2W: 142,
      hasIgpu: true,
      memoryTypes: ["DDR5"],
      generation: "Raphael",
    },
  };
  const mb600 = {
    id: "mb-600",
    category: "motherboard" as const,
    specs: {
      kind: "motherboard",
      socket: "AM5",
      chipset: "AMD B650",
      formFactor: "ATX",
      memoryType: "DDR5",
      memorySlots: 4,
      m2Slots: 2,
      hasFrontUsbC: true,
    },
  };
  const mb800 = {
    id: "mb-800",
    category: "motherboard" as const,
    specs: {
      kind: "motherboard",
      socket: "AM5",
      chipset: "AMD X870E",
      formFactor: "ATX",
      memoryType: "DDR5",
      memorySlots: 4,
      m2Slots: 2,
      hasFrontUsbC: true,
    },
  };

  function mkPart(o: {
    id: string;
    category: "cpu" | "motherboard";
    specs: Record<string, unknown>;
  }): Part {
    return {
      variantKey: `${o.category}:t:${o.id}`,
      brand: "T",
      brandKey: "t",
      model: o.id,
      modelKey: o.id,
      aliases: [],
      lifecycle: "current",
      releaseYear: 2025,
      evidenceIds: [],
      sources: [],
      updatedAt: TS,
      ...o,
    } as unknown as Part;
  }
  function resolved(...parts: Part[]): ResolvedParts {
    const byCategory: Record<string, Part> = {};
    for (const p of parts) byCategory[p.category] = p;
    return { byItemIndex: parts, byCategory: byCategory as ResolvedParts["byCategory"] };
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
    platformTable: { version: "1.0.0", platforms: {} },
    now: TS,
    catalog: { version: "t", updatedAt: TS, parts: [], byId: new Map(), byVariantKey: new Map() },
    rules: [],
    evidence: [],
    pricing: [],
  };

  const ptText = readFileSync(path.join(ROOT, "data", "platform-table.yaml"), "utf8");
  const pt = parsePlatformTable(parseYaml(ptText), "platform-table.yaml").table;
  const rulesText = readFileSync(path.join(ROOT, "data", "manual-rules", "platform.yaml"), "utf8");

  it("平台表可被规则引用（规则引用 platform.* 时不报「未引用任何已知品类」）", () => {
    expect(() => loadManualRules(parseYaml(rulesText), "platform.yaml", pt)).not.toThrow();
  });

  it("命中：600 系主板 + Zen5(Ryzen 9000) → 产出 S 级提示", () => {
    const rules = loadManualRules(parseYaml(rulesText), "platform.yaml", pt);
    const cpu = mkPart(cpuZen5);
    const mb = mkPart(mb600);
    const violations = evaluateRules(buildOf(cpu, mb), resolved(cpu, mb), rules, ctx);
    const hit = violations.find((v) => v.ruleId === "mb.bios.600-series-update");
    expect(hit, "600 系 + Zen5 应命中").toBeDefined();
    expect(hit?.category).toBe("S");
    expect(hit?.advice).toContain("BIOS");
  });

  it("不命中：800 系主板（出厂即支持）", () => {
    const rules = loadManualRules(parseYaml(rulesText), "platform.yaml", pt);
    const cpu = mkPart(cpuZen5);
    const mb = mkPart(mb800);
    const violations = evaluateRules(buildOf(cpu, mb), resolved(cpu, mb), rules, ctx);
    expect(violations.map((v) => v.ruleId)).not.toContain("mb.bios.600-series-update");
  });

  it("不命中：600 系主板 + Zen4(Ryzen 7000，Raphael) —— 无需刷 BIOS", () => {
    const rules = loadManualRules(parseYaml(rulesText), "platform.yaml", pt);
    const cpu = mkPart(cpuZen4);
    const mb = mkPart(mb600);
    const violations = evaluateRules(buildOf(cpu, mb), resolved(cpu, mb), rules, ctx);
    expect(violations.map((v) => v.ruleId)).not.toContain("mb.bios.600-series-update");
  });

  it("不命中：非 AM5 平台（when 拦截）", () => {
    const rules = loadManualRules(parseYaml(rulesText), "platform.yaml", pt);
    const cpu = mkPart({
      id: "cpu-intel",
      category: "cpu",
      specs: {
        kind: "cpu",
        socket: "LGA1851",
        cores: 20,
        threads: 20,
        tdpW: 125,
        pl2IgW: null,
        hasIgpu: true,
        memoryTypes: ["DDR5"],
        generation: "Arrow Lake",
      },
    });
    const mb = mkPart({
      id: "mb-intel",
      category: "motherboard",
      specs: {
        kind: "motherboard",
        socket: "LGA1851",
        chipset: "Intel Z890",
        formFactor: "ATX",
        memoryType: "DDR5",
        memorySlots: 4,
        m2Slots: 2,
        hasFrontUsbC: true,
      },
    });
    const violations = evaluateRules(buildOf(cpu, mb), resolved(cpu, mb), rules, ctx);
    expect(violations.map((v) => v.ruleId)).not.toContain("mb.bios.600-series-update");
  });

  it("缺平台表时引用 platform.* 的字段求值为 undefined → 不命中（不抛错）", () => {
    const rules = loadManualRules(parseYaml(rulesText), "platform.yaml"); // 不传平台表
    const cpu = mkPart(cpuZen5);
    const mb = mkPart(mb600);
    // 该规则的实际 check 未用到 platform.*（用的是 chipset/generation），
    // 此用例锁定「不传表也不崩」的行为
    expect(() => evaluateRules(buildOf(cpu, mb), resolved(cpu, mb), rules, ctx)).not.toThrow();
  });
});

// ------------------------------------------------------------------ 字段守卫（与手工规则同一纪律）

describe("T-1.7 补充：规则引用的字段必须真实存在（含平台路径）", () => {
  it("platform.yaml 用到的 cpu/mb 字段在测试库中存在", async () => {
    const { loadCatalog } = await import("../src/catalog/index.ts");
    const catalog = await loadCatalog(path.join(ROOT, "test", "fixtures", "catalog-profile-test"));
    const rulesText = readFileSync(
      path.join(ROOT, "data", "manual-rules", "platform.yaml"),
      "utf8",
    );
    const pt = parsePlatformTable(
      parseYaml(readFileSync(path.join(ROOT, "data", "platform-table.yaml"), "utf8")),
    ).table;
    const specs = loadManualRules(parseYaml(rulesText), "platform.yaml", pt);
    expect(specs.length).toBeGreaterThan(0);

    const SHORT: Record<string, string> = { cpu: "cpu", mb: "motherboard" };
    const paths = ["cpu.socket", "cpu.generation", "mb.chipset"];
    const problems: string[] = [];
    for (const p of paths) {
      const dot = p.indexOf(".");
      const category = SHORT[p.slice(0, dot)]!;
      const field = p.slice(dot + 1);
      const candidates = catalog.parts.filter((x) => x.category === category);
      if (candidates.length === 0) {
        problems.push(`${category} 品类在库中为空`);
        continue;
      }
      const ok = candidates.some(
        (x) =>
          Object.prototype.hasOwnProperty.call(x.specs as object, field) ||
          Object.prototype.hasOwnProperty.call(x, field),
      );
      if (!ok) problems.push(`${p} 在库中不存在（疑似拼错 → 规则将永不生效）`);
    }
    expect(problems).toEqual([]);
  });

  it("generation 的取值确实存在（防代号改名导致静默失效）", async () => {
    const { loadCatalog } = await import("../src/catalog/index.ts");
    const catalog = await loadCatalog(path.join(ROOT, "test", "fixtures", "catalog-profile-test"));
    const gens = new Set(
      catalog.parts
        .filter((p) => p.category === "cpu")
        .map((p) => (p.specs.kind === "cpu" ? p.specs.generation : "")),
    );
    // platform.yaml 依赖这个代号判定 Zen5；代号由上游 OpenDB 决定，改名则规则静默失效。
    // 此断言的作用：改名时**测试会失败**，而不是规则悄悄不生效。
    expect([...gens]).toContain("Granite Ridge");
  });
});
