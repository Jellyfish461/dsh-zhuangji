/**
 * 手工知识规则加载（T-1.8）。
 *
 * ## 为什么 YAML 解析在插件侧而不在 core
 *
 * core 的硬约束是**零运行时依赖**（design/11 §2.3），而 YAML 解析需要第三方库。
 * 分工：core 提供「已解析对象 → 可执行规则」的编译（`loadManualRules`），
 * 本文件负责「读文件 + YAML 解析」这一层。
 *
 * ## 失败策略（P5：不静默吞掉）
 *
 * 规则文件写错（缺 sources、DSL 语法错、品类拼错）时**整个加载失败并如实抛出**，
 * 绝不用「跳过这条规则」的方式掩盖 —— 手工规则是知识，静默失效会产出错误结论。
 * 目录不存在 = 合法状态（返回空数组），因为 v1.0 允许还没有手工规则。
 */

import { loadManualRules, type PlatformTable, type Rule } from "core";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

let rulesPromise: Promise<Rule[]> | null = null;

/** 随包分发的手工规则目录（lib/index.js 同级的 data/manual-rules） */
export function bundledManualRulesDir(): string {
  return fileURLToPath(new URL("../data/manual-rules", import.meta.url));
}

async function loadFrom(dir: string, platformTable?: PlatformTable): Promise<Rule[]> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"));
  } catch (err) {
    // 目录不存在 = 还没有手工规则（合法）；其余读目录错误照实抛出
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  files.sort(); // 确定性顺序（与构建/测试可复现一致）

  const out: Rule[] = [];
  for (const f of files) {
    const text = await readFile(path.join(dir, f), "utf8");
    const data: unknown = parseYaml(text);
    // 编译失败会抛 ManualRuleError，错误信息里带 origin 便于定位
    // 平台知识表传入编译期：规则可用 platform.* 路径引用平台事实（T-1.7）
    out.push(...loadManualRules(data, `manual-rules/${f}`, platformTable));
  }
  return out;
}

/**
 * 首次调用后缓存；失败不缓存（下次调用重试，错误在调用处如实抛出）。
 *
 * @param platformTable 平台知识表（T-1.7）—— 必须传入，否则引用 platform.* 的规则会静默失效
 */
export function getManualRules(platformTable?: PlatformTable): Promise<Rule[]> {
  if (!rulesPromise) {
    rulesPromise = loadFrom(bundledManualRulesDir(), platformTable).catch((err: unknown) => {
      rulesPromise = null;
      throw err;
    });
  }
  return rulesPromise;
}

export { loadFrom as __loadManualRulesFrom };
