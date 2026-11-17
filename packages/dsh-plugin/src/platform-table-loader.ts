/**
 * 平台知识表加载（T-1.7）。
 *
 * 与手工规则一致的分工：core 负责「已解析对象 → 校验后的 PlatformTable」，
 * 本文件负责「读文件 + YAML 解析」（core 零运行时依赖）。
 *
 * 🚨 校验是**强制**的：每条平台事实必须声明 `boundary`（适用边界由哪个字段决定）与 `sources`，
 * 缺任一项即抛错（见 core/src/platform-table.ts 文件头）。让写不清边界的条目进不来。
 */

import { parsePlatformTable, type ParsedPlatformTable, type PlatformTable } from "core";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

let cache: Promise<ParsedPlatformTable> | null = null;

/** 随包分发的平台知识表（lib/index.js 同级的 data/platform-table.yaml） */
export function bundledPlatformTablePath(): string {
  return fileURLToPath(new URL("../data/platform-table.yaml", import.meta.url));
}

async function load(): Promise<ParsedPlatformTable> {
  const text = await readFile(bundledPlatformTablePath(), "utf8");
  return parsePlatformTable(parseYaml(text), "platform-table.yaml");
}

/** 首次调用后缓存；失败不缓存（下次重试，错误在调用处如实抛出） */
export function getPlatformTable(): Promise<ParsedPlatformTable> {
  if (!cache) {
    cache = load().catch((err: unknown) => {
      cache = null;
      throw err;
    });
  }
  return cache;
}

/** 只取契约形状的部分（供 ReportContext） */
export async function getPlatformTableForContext(): Promise<PlatformTable> {
  return (await getPlatformTable()).table;
}
