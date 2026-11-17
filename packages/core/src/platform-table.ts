/**
 * 平台知识表加载与校验（T-1.7，契约 §9.1 的 `PlatformTable`）。
 *
 * ## 这个机制此前完全不存在
 *
 * `design/11` §2.1/§3 把平台知识表列为 M1 产出，但旧任务清单没有对应任务卡 → 被漏掉。
 * 实测：插件**硬传** `platformTable: { version: "none", platforms: {} }`，
 * 即不是"空表"，而是"没有表机制"。
 *
 * ## 🚨 本文件的核心职责是「守住内容纪律」，而不是解析
 *
 * 平台知识表是全项目最容易被写成「经验规则垃圾桶」的地方
 * （exec/21 §8 R1 记录了一个真实反例：把"AM5 内存甜点 6000–6400"当知识，实测被推翻）。
 * 因此**加载器强制**每条事实都必须声明：
 *  - `boundary`：这条事实的适用边界由**哪个字段**决定（答不上来就不该入库）
 *  - `sources`：来源（与手工规则同一纪律）
 *
 * 缺任一项 → 加载即报错。让"写不清楚边界"的条目**进不来**，比事后审查可靠。
 *
 * ## 零依赖分工
 *
 * 与手工规则一致：core 只接收**已解析的对象**，YAML 解析在插件/工具层
 * （core 的硬约束是零运行时依赖，design/11 §2.3）。
 */

import type { PlatformTable } from "./model/index.ts";

/** 一条平台事实的元信息（YAML 的 `facts[]`） */
export interface PlatformFact {
  /** 形如 "AM5.if1to1MaxMts"，必须与 `platforms` 里的键一一对应 */
  key: string;
  /** 🚨 适用边界由哪个字段决定（R1 的检查动作） */
  boundary: string;
  /** 事实依据（人话描述） */
  basis: string;
  /** 🚨 来源，非空 */
  sources: string[];
}

export interface ParsedPlatformTable {
  /** 可直接交给 ReportContext（契约 §9.1 形状） */
  table: PlatformTable;
  /** 各条事实的边界与来源（供审计/展示，不进入 ReportContext） */
  facts: PlatformFact[];
}

export class PlatformTableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlatformTableError";
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 解析 + 校验平台知识表。
 *
 * @param data 已解析的 YAML/JSON 内容（core 不做文件 IO）
 * @param origin 来源标识（文件名），仅用于错误信息定位
 */
export function parsePlatformTable(data: unknown, origin = "(inline)"): ParsedPlatformTable {
  if (!isRecord(data)) throw new PlatformTableError(`${origin}：顶层必须是对象`);

  const version = data.version;
  if (typeof version !== "string" || version.trim() === "") {
    throw new PlatformTableError(`${origin}：缺少 version（非空字符串）`);
  }

  const platformsRaw = data.platforms;
  if (!isRecord(platformsRaw)) throw new PlatformTableError(`${origin}：platforms 必须是对象`);

  // —— 校验 platforms 的取值类型（契约：number | string）——
  const table: PlatformTable = { version, platforms: {} };
  const declaredKeys = new Set<string>();
  for (const [platform, entries] of Object.entries(platformsRaw)) {
    if (!isRecord(entries)) throw new PlatformTableError(`${origin}：platforms.${platform} 必须是对象`);
    const clean: Record<string, number | string> = {};
    for (const [k, v] of Object.entries(entries)) {
      if (typeof v !== "number" && typeof v !== "string") {
        throw new PlatformTableError(
          `${origin}：platforms.${platform}.${k} 的值必须是 number 或 string（契约 §9.1），实际 ${JSON.stringify(v)}`,
        );
      }
      clean[k] = v;
      declaredKeys.add(`${platform}.${k}`);
    }
    table.platforms[platform] = clean;
  }

  // —— 校验每条事实都有 boundary + sources，且与 platforms 一一对应 ——
  const factsRaw = data.facts;
  if (!Array.isArray(factsRaw)) {
    throw new PlatformTableError(
      `${origin}：缺少 facts 数组 —— 每条平台事实都必须声明「适用边界由哪个字段决定」与来源（exec/21 §8 R1）`,
    );
  }
  const facts: PlatformFact[] = [];
  const factKeys = new Set<string>();
  factsRaw.forEach((raw, i) => {
    const where = `${origin} facts[${i}]`;
    if (!isRecord(raw)) throw new PlatformTableError(`${where}：必须是对象`);
    const key = raw.key;
    if (typeof key !== "string" || key.trim() === "") {
      throw new PlatformTableError(`${where}：key 必须是非空字符串`);
    }
    if (factKeys.has(key)) throw new PlatformTableError(`${where}：key 重复（${key}）`);
    factKeys.add(key);

    if (!declaredKeys.has(key)) {
      throw new PlatformTableError(
        `${where}：key "${key}" 在 platforms 中不存在 —— facts 必须与 platforms 一一对应`,
      );
    }

    const boundary = raw.boundary;
    if (typeof boundary !== "string" || boundary.trim() === "") {
      throw new PlatformTableError(
        `${where}（${key}）：缺少 boundary —— 必须写明「这条事实的适用边界由哪个字段决定」（exec/21 §8 R1）`,
      );
    }
    const basis = raw.basis;
    if (typeof basis !== "string" || basis.trim() === "") {
      throw new PlatformTableError(`${where}（${key}）：缺少 basis（事实依据）`);
    }
    if (!Array.isArray(raw.sources) || raw.sources.length === 0) {
      throw new PlatformTableError(`${where}（${key}）：sources 必须是非空数组`);
    }
    const sources = raw.sources.map((s, j) => {
      if (typeof s !== "string" || s.trim() === "") {
        throw new PlatformTableError(`${where}（${key}）：sources[${j}] 必须是非空字符串`);
      }
      return s;
    });

    facts.push({ key, boundary, basis, sources });
  });

  // 反向：platforms 里每个键都必须有 facts 条目（防止"偷偷加事实不写边界"）
  const missing = [...declaredKeys].filter((k) => !factKeys.has(k));
  if (missing.length > 0) {
    throw new PlatformTableError(
      `${origin}：以下 platforms 键缺少对应的 facts 条目（未声明边界与来源）：${missing.join("、")}`,
    );
  }

  return { table, facts };
}

/** 空表（尚未配置平台知识表时的合法值；注意 version 不再是 "none"） */
export function emptyPlatformTable(version = "empty"): PlatformTable {
  return { version, platforms: {} };
}
