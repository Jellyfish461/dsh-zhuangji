/**
 * 插件打包清单守卫（阶段 C2）。
 *
 * 用法：node tools/check-pack.mjs
 *
 * 为什么需要：`package.json` 的 `files` 里写了一个**不存在**的路径时，
 * npm/pnpm **静默忽略、不报错**。项目里已经踩过一次（`data/LICENSE` 与
 * `data/NOTICE.md` 写在 files 里但文件不存在，许可证因此没随包分发）。
 * 这类缺陷不会让任何测试变红，只会在用户装完之后才发现。
 *
 * 检查四件事：
 *   ① `files` 里每一项（去掉通配符后）都能在磁盘上找到匹配；
 *   ② `npm pack --dry-run` 的实际清单包含**必须随包分发**的文件；
 *   ③ `dsh-plugin.json`（dsh-std 0.15）的必填字段、id/apiVersion 格式、
 *      `x-display` 引用的 icon/locales 真实存在、permissions 结构合法。
 *   ④ v3.0 薄插件守卫：只保留三个无状态工具，禁止 v2 会话/回执/CUA/平台适配
 *      符号和依赖重新进入安装包。
 */

import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PKG_DIR = path.join(ROOT, "packages", "dsh-plugin");
const errors = [];
const fail = (msg) => errors.push(msg);

// —— ① files 字段不得指向不存在的路径 ——
const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
for (const entry of pkg.files ?? []) {
  if (entry.includes("*")) continue; // 通配由 ② 的实际清单兜底
  const abs = path.join(PKG_DIR, entry);
  if (!existsSync(abs)) fail(`package.json 的 files 引用了不存在的路径：${entry}`);
}

// —— ② 实际打包清单必须包含这些文件 ——
const required = [
  "package.json",
  "lib/index.js",
  "cordis.patch.yml",
  "dsh-plugin.json",
  "icon.svg",
  "README.md",
  "README.en.md",
  "CHANGELOG.md",
  "locale/zh.json",
  "locale/en.json",
  "data/LICENSE",
  "data/NOTICE.md",
  "data/platform-table.yaml",
  "data/manual-rules/psu.yaml",
];

let packed = [];
try {
  // --json 的输出是一行 JSON；stderr 里可能有 pnpm 的提示，忽略
  // 固定命令字符串（无外部输入）跨平台交给 shell 解析；
  // execFileSync 不会拆命令字符串，在 Linux CI 上会把整串当成可执行文件名。
  const out = execSync("npm pack --dry-run --json", {
    cwd: PKG_DIR,
    encoding: "utf8",
  });
  const parsed = JSON.parse(out.slice(out.indexOf("[")));
  packed = parsed[0]?.files?.map((f) => f.path.replace(/\\/g, "/")) ?? [];
} catch (e) {
  fail(`npm pack --dry-run 执行失败：${e instanceof Error ? e.message : String(e)}`);
}

if (packed.length > 0) {
  const set = new Set(packed);
  for (const f of required) {
    if (!set.has(f)) fail(`实际打包清单缺少：${f}（会被 npm 静默忽略）`);
  }
  const catalogFiles = packed.filter((f) => f.startsWith("data/catalog/"));
  if (catalogFiles.length > 0) {
    fail(`插件不再随包型号库，但打包清单仍包含：${catalogFiles.join("、")}`);
  }
}

// —— ④ v3.0 薄插件守卫 ——
const builtEntry = path.join(PKG_DIR, "lib", "index.js");
if (existsSync(builtEntry)) {
  const built = readFileSync(builtEntry, "utf8");
  const requiredTools = ["zhuangji_audit", "zhuangji_compare", "zhuangji_build"];
  for (const toolName of requiredTools) {
    if (!built.includes(toolName)) {
      fail(`lib/index.js 缺少 v3.0 工具：${toolName}`);
    }
  }
  const forbiddenBuilt = [
    ["v2 重型工具", /zhuangji_session|zhuangji_capture_spec|zhuangji_capture_offer|zhuangji_action_|zhuangji_finalize/],
    ["v2 状态对象", /SessionGrant|CaptureReceipt|CheckoutOffer|ActionApproval|MerchantStatement/],
    ["一次性放行标识", /\bfinalId\b/],
    ["CUA/浏览器自动化依赖", /@deepseek-ai\/dsh-computer-use|@deepseek-ai\/dsh-cua|@deepseek-ai\/dsh-user-approval|\bplaywright\b|\bdsh-cua\b/],
  ];
  for (const [label, pattern] of forbiddenBuilt) {
    const match = pattern.exec(built);
    if (match) {
      fail(`lib/index.js 含禁止的${label}：${match[0]}`);
    }
  }
}

const forbiddenDeps = new Set([
  "@deepseek-ai/dsh-computer-use",
  "@deepseek-ai/dsh-cua",
  "@deepseek-ai/dsh-user-approval",
  "playwright",
  "playwright-core",
]);
for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
  for (const dep of Object.keys(pkg[field] ?? {})) {
    if (forbiddenDeps.has(dep)) {
      fail(`package.json 的 ${field} 仍包含 v2 依赖：${dep}`);
    }
  }
}

// —— ③ dsh-plugin.json 结构 ——
const manifestPath = path.join(PKG_DIR, "dsh-plugin.json");
if (existsSync(manifestPath)) {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  // 版本一致性：package.json ↔ dsh-plugin.json ↔ 构建产物里的 PLUGIN_VERSION
  if (m.version !== pkg.version) {
    fail(`版本不一致：package.json=${pkg.version} / dsh-plugin.json=${m.version}`);
  }
  if (existsSync(builtEntry)) {
    const built = readFileSync(builtEntry, "utf8");
    if (!built.includes(`@${pkg.version}`)) {
      fail(`lib/index.js 的 PLUGIN_VERSION 与 package.json 版本不一致（应为 @${pkg.version}）`);
    }
  }
  for (const key of ["$schema", "manifestVersion", "id", "name", "version", "facets"]) {
    if (m[key] === undefined) fail(`dsh-plugin.json 缺少必填字段：${key}`);
  }
  if (m.manifestVersion !== "0.15") fail(`manifestVersion 应为 "0.15"：${m.manifestVersion}`);
  if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9][a-z0-9-]*)+$/.test(String(m.id))) {
    fail(`dsh-plugin.json 的 id 不符合 schema（必须带 . 或 - 分隔）：${m.id}`);
  }
  const facet = m.facets?.host;
  if (!facet?.entry || !existsSync(path.join(PKG_DIR, facet.entry))) {
    fail(`facets.host.entry 不存在：${facet?.entry}`);
  }
  if (!/^v[1-9][0-9]*(?:(?:alpha|beta)[1-9][0-9]*)?$/.test(String(facet?.apiVersion))) {
    fail(`facets.host.apiVersion 不符合 schema：${facet?.apiVersion}`);
  }
  const extraKeys = Object.keys(m).filter(
    (k) => !["$schema", "manifestVersion", "id", "name", "version", "facets", "requires", "permissions", "contributes", "subscriptions", "license", "source", "artifact", "compat", "overrides"].includes(k),
  );
  if (extraKeys.length > 0) fail(`dsh-plugin.json 含 schema 不允许的顶层字段：${extraKeys.join(", ")}`);
  for (const p of m.permissions ?? []) {
    if (!p?.name || !p?.scope) fail(`permissions 项缺少 name/scope：${JSON.stringify(p)}`);
  }
  for (const d of m.contributes?.["x-display"] ?? []) {
    if (typeof d.icon === "string" && !existsSync(path.join(PKG_DIR, d.icon))) {
      fail(`x-display.icon 不存在：${d.icon}`);
    }
    for (const loc of d.locales ?? []) {
      if (!existsSync(path.join(PKG_DIR, loc))) fail(`x-display.locales 引用了不存在的文件：${loc}`);
    }
  }
}

console.log(`打包清单：${packed.length} 个文件；必含项 ${required.length} 个`);
if (errors.length > 0) {
  console.error(`\n❌ ${errors.length} 处问题：`);
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log("✅ 打包清单与 dsh-plugin.json 校验通过");
