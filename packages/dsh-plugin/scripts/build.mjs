/**
 * 构建插件包（可重复运行、结果确定）：
 *  ① 拷贝手工知识规则 data/manual-rules —— T-1.8（YAML 由插件侧解析，core 保持零依赖）
 *  ② esbuild 打包 src/index.ts → lib/index.js
 *     core 零 npm 依赖，直接内联进产物；@deepseek-ai/* 框架包保持 external（由 DSH 运行时提供）
 *
 * 2026-11-16：不再随包型号库。具体参数必须来自配置单原文或会话内官网观测。
 */

import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(path.dirname(pkgRoot));

// 手工知识规则（T-1.8）：源在 packages/core/data/manual-rules，随包分发到插件 data/
const manualSrc = path.join(repoRoot, "packages", "core", "data", "manual-rules");
const manualDst = path.join(pkgRoot, "data", "manual-rules");
await rm(manualDst, { recursive: true, force: true });
await mkdir(manualDst, { recursive: true });
await cp(manualSrc, manualDst, { recursive: true });

// 平台知识表（T-1.7）：单文件，源在 packages/core/data/platform-table.yaml
await cp(
  path.join(repoRoot, "packages", "core", "data", "platform-table.yaml"),
  path.join(pkgRoot, "data", "platform-table.yaml"),
);

// 数据许可随包分发（package.json files 已声明 data/LICENSE、data/NOTICE.md）
const coreDataDir = path.join(repoRoot, "packages", "core", "data");
for (const f of ["LICENSE", "NOTICE.md"]) {
  await cp(path.join(coreDataDir, f), path.join(pkgRoot, "data", f));
}

await build({
  entryPoints: [path.join(pkgRoot, "src", "index.ts")],
  outfile: path.join(pkgRoot, "lib", "index.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  // yaml 是插件的**声明依赖**（package.json dependencies），安装时会被装进 node_modules，
  // 故保持 external —— 内联会把 280KB 解析器塞进产物（实测 87KB → 367KB），无必要。
  external: ["@deepseek-ai/*", "yaml"],
  logLevel: "info",
});
