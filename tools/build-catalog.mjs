/**
 * T-1.2 型号库构建流水线（已废弃，仅保留用于生成开发测试快照）：
 * BuildCores OpenDB → data/catalog-full/*.json
 *
 * 2026-11-16 起插件不再随包型号库；不要把这些产物复制回 packages/core/data/catalog。
 *
 * 映射依据：docs/PROJECT.md §5 数据模型（T-1.1）。
 * 可重复构建：同一上游快照 + 同一参数 → 输出确定（排序、归一、去重全部确定性）；
 * 上游更新后重跑即可，不手工维护。
 *
 * 用法：
 *   node tools/build-catalog.mjs                    # 下载并缓存上游 tarball 后构建
 *   node tools/build-catalog.mjs --offline          # 只用已缓存的 tarball
 *   OPENDB_TARBALL=<path> node tools/build-catalog.mjs   # 用本地 tarball
 *
 * 产出：packages/core/data/catalog-full/{cpu,gpu,...}.json + _meta.json（构建元数据）
 *
 * 🚨 这是**开发用全量快照**（gitignored），不随插件分发。
 *    默认包由 `tools/build-profile-catalog.mjs` 从该快照生成兼容性画像。
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "buildcores/buildcores-open-db";
// 主通道 codeload（直连稳定）；备选 github.com archive（会 302 到 codeload）
const TARBALL_URLS = [
  `https://codeload.github.com/${REPO}/tar.gz/refs/heads/main`,
  `https://github.com/${REPO}/archive/refs/heads/main.tar.gz`,
];
const API_COMMIT_URL = `https://api.github.com/repos/${REPO}/commits/main`;

const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CACHE_DIR = path.join(REPO_ROOT, "tools", ".cache");
const OUT_DIR = path.join(REPO_ROOT, "packages", "core", "data", "catalog-full");
const SUPPLEMENT_DIR = path.join(REPO_ROOT, "tools", "cn-supplement");

/** 构建参数（写入 _meta.json，调整即重建） */
// 「current/previous 代际」的落地参数：currentYear-2 起入选（再旧的 lifecycle=eol，
// 不属于任务清单定义的筛选范围）
const MIN_RELEASE_YEAR = 2024;
const CATEGORIES = [
  "CPU",
  "GPU",
  "Motherboard",
  "RAM",
  "Storage",
  "PSU",
  "CPUCooler",
  "PCCase",
];
const CATEGORY_KEY = {
  CPU: "cpu",
  GPU: "gpu",
  Motherboard: "motherboard",
  RAM: "memory",
  Storage: "storage",
  PSU: "psu",
  CPUCooler: "cooler",
  PCCase: "case",
};

// ---------------------------------------------------------------- utilities

function die(msg) {
  console.error(`build-catalog: ${msg}`);
  process.exit(1);
}

/** kebab-case 归一：小写、非字母数字转连字符、折叠连字符、去首尾连字符 */
function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** 插槽归一（design/13 §1）："LGA 1700" → "LGA1700"，保证 R9 严格相等比较 */
function normSocket(s) {
  return s.replace(/\s+/g, "");
}

/**
 * 拼接 modelKey 时的 **token 级去重**（2026-10-14，T-2.3 待办 ⑤ 的根因修复）。
 *
 * 🚨 为什么需要它：OpenDB 的部分条目字段会**互相重叠**。实测两类：
 *   ① Galax（影驰）显卡：`chipset` 与 `metadata.series` 完全相同（都是 "GeForce RTX 5060 Ti"），
 *      且 `variant` 字段填的是**品牌名**（"GALAX"）；
 *   ② 华硕个别散热器：`variant` 自身就是重复的（"White Edition White Edition"）。
 *
 * 原实现把 `series + chipset + variant` 盲目拼起来，于是产出
 * `geforce-rtx-5060-ti-geforce-rtx-5060-ti-galax` 这类「型号名重复拼接」条目
 * —— 实测全库 **130 条（1.0%）**，gpu 129 / cooler 1。
 *
 * 后果不只是难看：这类条目会**吸引误配**。T-2.3 的失败 ③（"影驰GeForce RTX 5060 Ti 魔刃MAX OC"
 * 本应拒答，却被判成型号）就是被 `gpu:galax:…-5060-ti-galax:8g` 吸走的。
 *
 * 修法：按 **token** 合并，已出现过的 token 不再重复追加。series 与 chipset 重叠时自动折叠；
 * 而 chipset 与 series **不同**的情况（原注释提到的 ProArt 4070S / 5070Ti）仍保留区分度，
 * 因为它们的 chipset token 没出现过。
 */
function mergeByToken(...parts) {
  const tokens = [];
  for (const part of parts) {
    // 🚨 必须**先整体 slugify 再按 "-" 切开**，不能直接在原文上按空白切。
    // 反例（实测命中）：`series = "KRPW-L5-500W/80+"`、`variant = "500W 80+"`。
    // 只在空白处切分的话，series 会产出单个 token `"500w-80"`，而 variant 产出 `"500w"`/`"80"`，
    // 两边**对不上**，重叠识别不出来 → 仍会拼出 `krpw-l5-500w-80-500w-80`。
    // 整体 slugify 后 `/`、`+`、下划线都变成分隔符，两边才归约到同一组 token。
    for (const token of slugify(part ?? "").split("-")) {
      if (token) tokens.push(token);
    }
  }
  return collapseRepeatedRuns(tokens).join("-");
}

/**
 * 折叠「相邻的重复 token 段」——**只折叠长度 ≥ 2 的段**。
 *
 * 🚨 为什么必须限制到 ≥2（这是实测踩出来的）：
 * 若改成「所有重复 token 只保留一份」，会**合并掉不同产品**。实测三个反例：
 *   · `Thermalright Silver **Arrow** ITX` 与 `Thermalright Silver **Soul**` —— 共享 `silver`，被并成同一条；
 *   · `ASRock B850M **Challenger** WiFi` 与另一个 `Challenger` 型号；
 *   · `ASRock X870E **Taichi**` 与另一个 `Taichi` 型号。
 * 重建后**净少 3 条真型号**（variantKey 撞键被丢弃）——这是数据丢失，不是清洗。
 * 限制到 ≥2 后，这三个都保留；而当初定位的 130 条脏数据全部是 ≥2 token 的整段重复，仍会被折叠。
 *
 * 对**不含重复段**的条目，输出与旧实现 `slugify(join(" "))` 逐字符相同，
 * 因此不会改动无关条目的 modelKey。
 */
function collapseRepeatedRuns(tokens) {
  const out = tokens.slice();
  let changed = true;
  while (changed) {
    changed = false;
    for (let run = Math.floor(out.length / 2); run >= 2 && !changed; run -= 1) {
      for (let i = 0; i + 2 * run <= out.length; i += 1) {
        const a = out.slice(i, i + run).join(" ");
        const b = out.slice(i + run, i + 2 * run).join(" ");
        if (a === b) {
          out.splice(i + run, run);
          changed = true;
          break;
        }
      }
    }
  }
  return out;
}

/**
 * 检测「型号名重复拼接」——用于构建期断言（T-2.3 待办 ⑤）。
 * 判据与当初统计那 130 条时**完全一致**，避免口径漂移：
 *   ① 相邻的 2-token 段重复（`a-b-a-b`）；
 *   ② 整串前后两半相同（`x-x`）。
 */
function hasRepeatedTokenRun(modelKey) {
  const tok = String(modelKey).split("-").filter(Boolean);
  for (let i = 0; i + 3 < tok.length; i++) {
    if (tok[i] === tok[i + 2] && tok[i + 1] === tok[i + 3]) return true;
  }
  const half = Math.floor(tok.length / 2);
  if (half >= 2 && tok.slice(0, half).join("-") === tok.slice(half, half * 2).join("-")) {
    return true;
  }
  return false;
}

function orNull(v) {
  return v === undefined ? null : v;
}

/**
 * 诊断用启发式：`series` 是否形如**芯片组 / 家族 / 代数标签**（而不是产品系列）。
 *
 * ⚠️ 口径**偏保守**（会把 `Core i5 6000` 这类"代数标签"也算进来），因为目的只是给 M1 一个规模量级，
 * 不作为自动改写的依据。典型三类：
 *   · 主板/显卡：series 的 token 全落在 chipset 里（如 series="B660"、chipset="Intel B660"）
 *   · CPU：series 形如 `Ryzen 5` / `Core i5` / `AMD A10` / `Xeon E5` / `Threadripper 9000`
 *
 * 🚨 **刻意不加**「`series` 与 `modelKey` 相等」这一条：那条几乎总成立（很多条目就只有 series 一个来源），
 * 会让计数虚高到没有决策价值。只保留上面两类真正可疑的形态。
 */
function looksLikeFamilyLabel(series, chipset, category, modelKey) {
  if (!series) return false;
  const key = (s) => slugify(s);
  const st = key(series).split("-").filter(Boolean);
  if (st.length === 0) return false;
  const chip = key(chipset);
  if (chip && st.every((t) => chip.includes(t))) return true;
  if (category === "cpu" && /^(amd |intel )?(ryzen \d|core i\d|core ultra|a\d+|fx|athlon|pentium|celeron|xeon|threadripper)/i.test(series))
    return true;
  void modelKey;
  return false;
}

// -------------------------------------------------------------- ① 获取上游

/**
 * 缓存 tarball 的 commit 伴生文件（每条 tarball 旁边 `.commit`）。
 *
 * 🚨 为什么需要它（2026-10-14 实测发现的一个 **provenance bug**）：
 * 原实现无论数据来自缓存还是新下载，都去 GitHub API 取**当前** main 的 commit 写进 `_meta.json`。
 * 于是用缓存重建时，`_meta.json` 记的是「构建当天」的 commit，**与实际数据不符**
 * （实测：缓存 tarball 下载于 10-12，而 10-14 的重建把 commit 写成当天 API 返回的值）。
 * 而 `_meta.json` 的存在意义正是「可审计、可重建」（design/11 §3 / §8 R3）——
 * 记错 commit 等于审计链断裂。
 *
 * 修法：**下载成功时立刻把 commit 记进伴生文件**；此后从缓存构建时读它。
 * 拿不到（老缓存无伴生文件）→ 如实记 "unknown"，不再拿一个看似合理却不对的值。
 */
function commitSidecarPath(tarballFile) {
  return `${tarballFile}.commit`;
}

/**
 * 读伴生文件。格式为 JSON `{ commit, downloadedAt }`；
 * 兼容早期只写 commit 纯文本的形式（视为 `{ commit }`）。
 */
function readSidecar(tarballFile) {
  const p = commitSidecarPath(tarballFile);
  if (!existsSync(p)) return {};
  try {
    const raw = readFileSync(p, "utf8").trim();
    if (raw === "") return {};
    if (raw.startsWith("{")) {
      const j = JSON.parse(raw);
      return { commit: j.commit, downloadedAt: j.downloadedAt };
    }
    return { commit: raw }; // 早期纯文本
  } catch {
    return {};
  }
}

function readCachedCommit(tarballFile) {
  const c = readSidecar(tarballFile).commit;
  return typeof c === "string" && c !== "" ? c : "unknown";
}

/**
 * 数据获取时间（ISO 8601 带时区）。
 * 优先伴生文件记录的下载时间；回退 tarball 的 mtime（对老缓存也能给出**真实早于构建**的时间）。
 */
function resolveDataFetchedAt(tarballFile) {
  const recorded = readSidecar(tarballFile).downloadedAt;
  if (typeof recorded === "string" && recorded !== "") return recorded;
  try {
    return statSync(tarballFile).mtime.toISOString().replace("Z", "+00:00");
  } catch {
    return new Date().toISOString().replace("Z", "+00:00");
  }
}

async function resolveTarball(args) {
  const offline = args.includes("--offline");
  const envTarball = process.env.OPENDB_TARBALL;
  if (envTarball) {
    if (!existsSync(envTarball)) die(`OPENDB_TARBALL 不存在：${envTarball}`);
    // 外部指定的 tarball：其 commit 无法从缓存推断，由调用方用 OPENDB_COMMIT 提供
    return { file: envTarball, fromCache: true, commit: process.env.OPENDB_COMMIT ?? "unknown" };
  }
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, "opendb-main.tar.gz");
  if (existsSync(file)) {
    // 从缓存构建：commit 必须来自**当初下载时**的记录，不能现取
    return { file, fromCache: true, commit: readCachedCommit(file) };
  }
  if (offline) die(`--offline 但缓存不存在：${file}（先联网跑一次，或设 OPENDB_TARBALL）`);
  let ok = false;
  for (const url of TARBALL_URLS) {
    console.log(`下载 ${url} …`);
    try {
      await download(url, file);
      ok = true;
      break;
    } catch (e) {
      console.log(`  通道失败：${e.message}`);
    }
  }
  if (!ok) die(`全部下载通道失败（${TARBALL_URLS.join(", ")}）`);
  // 🚨 下载成功立即记录 commit —— 此刻 API 返回的才**对应**这份 tarball
  const commit = await fetchUpstreamCommit();
  try {
    writeFileSync(
      commitSidecarPath(file),
      JSON.stringify({ commit, downloadedAt: new Date().toISOString().replace("Z", "+00:00") }) + "\n",
      "utf8",
    );
  } catch (e) {
    console.log(`  （commit 伴生文件写入失败，不影响构建：${e.message}）`);
  }
  return { file, fromCache: false, commit };
}

/** 下载：优先 node fetch，失败回退系统 curl（Windows 10+ 自带；本机 node fetch 对 github.com 被 ECONNRESET） */
async function download(url, dest) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "zhuangji-build-catalog" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    return;
  } catch (e) {
    console.log(`  fetch 失败（${e.message}），回退 curl …`);
  }
  execFileSync("curl", ["-sSL", "--fail", "--max-time", "300", "-o", dest, url], {
    stdio: "pipe",
  });
  const head = readFileSync(dest).subarray(0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) die(`下载内容不是 gzip（${dest}）`);
}

async function fetchUpstreamCommit() {
  try {
    const res = await fetch(API_COMMIT_URL, {
      headers: { "User-Agent": "zhuangji-build-catalog" },
    });
    if (!res.ok) return "unknown";
    const j = await res.json();
    return j.sha ?? "unknown";
  } catch {
    return "unknown"; // 记录上游 commit 尽力而为；获取失败不阻塞构建
  }
}

function extractTarball(tarballFile, destDir) {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  // GNU tar 会把 "D:" 当远程主机 → --force-local；且必须传正斜杠路径（反斜杠会被转义打碎）。
  // bsdtar（Win10+ 常见）无此问题，但本机没有，统一走 GNU tar + 归一路径。
  const posix = (p) => p.replaceAll("\\", "/");
  execFileSync("tar", ["--force-local", "-xzf", posix(tarballFile), "-C", posix(destDir)], {
    stdio: "pipe",
  });
  // tarball 顶层目录名带分支后缀（buildcores-open-db-main/），找它
  const [top] = readdirSync(destDir);
  return path.join(destDir, top);
}

// -------------------------------------------------------------- ②–④ 映射

const FF_MAP = { ATX: "ATX", EATX: "EATX", "Micro ATX": "MATX", "Mini-ITX": "ITX" };

function mapFormFactor(ff) {
  return FF_MAP[ff] ?? null; // 未映射值 → null → 条目标记 incomplete（绝不静默丢弃字段）
}

function pcieVersionOf(iface) {
  const m = /^PCIe (\d+)\.0/.exec(iface ?? "");
  return m ? Number(m[1]) : null;
}

function pcieLanesOf(iface) {
  const m = /x(\d+)$/.exec(iface ?? "");
  return m ? Number(m[1]) : null;
}

function gpuConnectors(pc) {
  const out = [];
  if (pc?.pcie_12vhpwr > 0) out.push(`12VHPWR x ${pc.pcie_12vhpwr}`);
  if (pc?.pcie_12V_2x6 > 0) out.push(`12V-2x6 x ${pc.pcie_12V_2x6}`);
  if (pc?.pcie_8_pin > 0) out.push(`8pin x ${pc.pcie_8_pin}`);
  if (pc?.pcie_6_pin > 0) out.push(`6pin x ${pc.pcie_6_pin}`);
  return out;
}

/** memoryProfile → { expo, xmp }（design/13 §4：数组 null → null，不猜 false） */
function profileFlags(list) {
  return {
    expo: Array.isArray(list) ? list.includes("EXPO") : null,
    xmp: Array.isArray(list) ? list.includes("XMP") : null,
  };
}

const MAPPERS = {
  // modelKey 组成：series +（GPU 追加 chipset）+ variant；全缺时退 metadata.name。
  // 只用 series+variant 会让"同系列不同芯片"的条目撞 variantKey（实测 ProArt 4070S/5070Ti），必须带芯片。
  CPU(r) {
    const isAmd = (r.socket ?? "").startsWith("AM");
    const specs = {
      kind: "cpu",
      socket: r.socket ? normSocket(r.socket) : null,
      cores: orNull(r.cores?.total),
      threads: orNull(r.cores?.threads),
      baseClockGhz: orNull(r.clocks?.performance?.base),
      boostClockGhz: orNull(r.clocks?.performance?.boost),
      tdpW: orNull(r.specifications?.tdp),
      // design/13 §1：AMD ppt ≈ 持续功耗上限；Intel 无公布 → null
      pl2W: isAmd ? orNull(r.specifications?.ppt) : null,
      hasIgpu: r.specifications?.integratedGraphics?.model != null,
      memoryTypes: (r.specifications?.memory?.types ?? []).filter(
        (t) => t === "DDR4" || t === "DDR5",
      ),
      maxMemoryMts: null, // OpenDB 无内存频率字段（design/13 Q3）
      pcieVersion: null,
      pcieLanes: null,
      generation: r.coreFamily ?? r.metadata?.series ?? null,
    };
    return { specs, lifecycleYear: r.metadata?.releaseYear };
  },
  GPU(r) {
    const chipset = orNull(r.chipset);
    const specs = {
      kind: "gpu",
      chipset,
      vramGb: orNull(r.memory),
      vramType: orNull(r.memory_type),
      lengthMm: orNull(r.length),
      thicknessSlots: orNull(r.total_slot_width) ?? orNull(r.case_expansion_slot_width),
      powerConnectors: gpuConnectors(r.power_connectors),
      tdpW: orNull(r.tdp),
      peakPowerW: null,
      pcieVersion: pcieVersionOf(r.interface),
      pcieLanes: pcieLanesOf(r.interface),
    };
    const disc = specs.vramGb != null ? `${specs.vramGb}g` : "";
    return { specs, lifecycleYear: r.metadata?.releaseYear, discriminator: disc, modelKeyExtra: chipset };
  },
  Motherboard(r) {
    const specs = {
      kind: "motherboard",
      socket: r.socket ? normSocket(r.socket) : null,
      chipset: orNull(r.chipset),
      formFactor: mapFormFactor(r.form_factor),
      memoryType: orNull(r.memory?.ram_type),
      memorySlots: orNull(r.memory?.slots),
      maxMemoryMts: null,
      vrmPhases: null,
      m2Slots: Array.isArray(r.m2_slots) ? r.m2_slots.length : null,
      sataPorts: orNull(r.storage_devices?.sata_6_gb_s),
      // 近似映射（design/13 §2）：20Gbps+ 前置 header 均为 Type-C；全 null → 不猜
      hasFrontUsbC:
        r.usb_headers?.usb_3_2_gen_2x2 == null &&
        r.usb_headers?.usb_4 == null &&
        r.usb_headers?.usb_4_80g == null
          ? null
          : (r.usb_headers?.usb_3_2_gen_2x2 ?? 0) > 0 ||
            (r.usb_headers?.usb_4 ?? 0) > 0 ||
            (r.usb_headers?.usb_4_80g ?? 0) > 0,
      biosMinCpuGeneration: null,
    };
    return { specs, lifecycleYear: r.metadata?.releaseYear };
  },
  RAM(r) {
    const kitCount = orNull(r.modules?.quantity);
    const total = orNull(r.capacity);
    // design/13 §4：perStick 以 capacity/kitCount 为准；modules.capacity_gb 分歧记日志
    const perStick = kitCount > 0 && total != null ? Math.round(total / kitCount) : null;
    if (perStick != null && r.modules?.capacity_gb != null && r.modules.capacity_gb !== perStick) {
      logDivergence(`RAM perStick 分歧：${r.metadata?.name} modules=${r.modules.capacity_gb} vs capacity/kit=${perStick}（取后者）`);
    }
    const flags = profileFlags(r.profile_support);
    const specs = {
      kind: "memory",
      memoryType: orNull(r.ram_type),
      totalCapacityGb: total,
      kitCount,
      perStickGb: perStick ?? orNull(r.modules?.capacity_gb),
      speedMts: orNull(r.speed),
      casLatency: orNull(r.cas_latency),
      rank: null,
      voltage: orNull(r.voltage),
      expoProfile: flags.expo,
      xmpProfile: flags.xmp,
    };
    const disc =
      specs.memoryType != null && specs.speedMts != null && total != null && kitCount != null
        ? `ddr${String(specs.memoryType).slice(3)}-${specs.speedMts}-${total}g-kit${kitCount}`
        : "";
    return { specs, lifecycleYear: r.metadata?.releaseYear, discriminator: disc };
  },
  Storage(r) {
    const iface = orNull(r.interface);
    const isM2 = (iface ?? "").startsWith("M.2");
    const specs = {
      kind: "storage",
      interface: isM2 ? "NVMe" : (iface ?? "").startsWith("SATA") || r.storage_type === "HDD" ? "SATA" : null,
      capacityGb: orNull(r.capacity),
      nand: null, // OpenDB 无 NAND 类型（design/13 §5，T-1.3 官网补）
      // 近似映射：SSD cache>0 → 有 DRAM；HDD 的 cache 是缓冲，不算
      hasDram:
        r.storage_type === "SSD"
          ? r.cache == null
            ? null
            : r.cache > 0
          : null,
      tbw: null,
      formFactor: r.form_factor ? String(r.form_factor).replace("-", " ") : null,
      pcieVersion: pcieVersionOf(iface),
    };
    const cap = specs.capacityGb;
    const disc = cap != null ? (cap % 1000 === 0 ? `${cap / 1000}tb` : `${cap}gb`) : "";
    return { specs, lifecycleYear: r.metadata?.releaseYear, discriminator: disc };
  },
  PSU(r) {
    const pc = r.connectors ?? {};
    const conn = [];
    if (pc.pcie_12vhpwr > 0) conn.push(`12VHPWR x ${pc.pcie_12vhpwr}`);
    if (pc.pcie_12V_2x6 > 0) conn.push(`12V-2x6 x ${pc.pcie_12V_2x6}`);
    if (pc.pcie_6_plus_2_pin > 0) conn.push(`8pin x ${pc.pcie_6_plus_2_pin}`);
    if (pc.pcie_6_pin > 0) conn.push(`6pin x ${pc.pcie_6_pin}`);
    if (pc.eps_8_pin > 0) conn.push(`EPS8pin x ${pc.eps_8_pin}`);
    const eff = orNull(r.efficiency_rating);
    const specs = {
      kind: "psu",
      wattageW: orNull(r.wattage),
      efficiency: eff ? String(eff).replace("80+", "80Plus") : null,
      modular:
        r.modular === "Full"
          ? "full"
          : r.modular === "Semi-Modular"
            ? "semi"
            : r.modular === "Non-Modular"
              ? "none"
              : null,
      lengthMm: orNull(r.length),
      connectors: conn,
      atxVersion: null,
    };
    const disc = specs.wattageW != null ? `${specs.wattageW}w` : "";
    return { specs, lifecycleYear: r.metadata?.releaseYear, discriminator: disc };
  },
  CPUCooler(r) {
    const type = r.water_cooled === true ? "aio" : r.water_cooled === false ? "air" : null;
    const noise = [r.min_noise_level, r.max_noise_level].filter((v) => v != null);
    const specs = {
      kind: "cooler",
      type,
      tdpRatingW: null, // 🚨 OpenDB 无解热字段（design/13 Q1），T-1.3 官网补
      heightMm: orNull(r.height),
      radiatorSizeMm: orNull(r.radiator_size),
      supportedSockets: (r.cpu_sockets ?? []).map(normSocket),
      noiseDb: noise.length === 2 ? Math.round(((noise[0] + noise[1]) / 2) * 10) / 10 : null,
    };
    return { specs, lifecycleYear: r.metadata?.releaseYear };
  },
  PCCase(r) {
    const specs = {
      kind: "case",
      supportedFormFactors: (r.supported_motherboard_form_factors ?? [])
        .map(mapFormFactor)
        .filter((v) => v != null),
      maxGpuLengthMm: orNull(r.max_video_card_length),
      maxCoolerHeightMm: orNull(r.max_cpu_cooler_height),
      radiatorSupport: null, // 🚨 PCCase schema 无冷排字段（design/13 Q1），T-1.3 官网补
      fanSlots: null,
      includedFans: null,
      frontUsbC: null,
    };
    return { specs, lifecycleYear: r.metadata?.releaseYear };
  },
};

// ------------------------------------------------------- 中国型号补充（T-1.3）

// 契约 §3.2 的 [req] 规格字段（与 packages/core/src/catalog/validate.ts 保持一致；
// 此处重复是为让纯 Node 脚本不依赖 TS 编译——两处必须同步修改）
const REQ_SPEC_FIELDS = {
  cpu: ["socket", "cores", "threads", "tdpW", "hasIgpu", "memoryTypes", "generation"],
  motherboard: ["socket", "chipset", "formFactor", "memoryType", "memorySlots", "m2Slots", "hasFrontUsbC"],
  gpu: ["chipset", "vramGb", "lengthMm", "powerConnectors", "tdpW"],
  memory: ["memoryType", "totalCapacityGb", "kitCount", "perStickGb", "speedMts", "expoProfile", "xmpProfile"],
  storage: ["interface", "capacityGb"],
  psu: ["wattageW"],
  cooler: ["type", "tdpRatingW", "supportedSockets"],
  case: ["supportedFormFactors", "maxGpuLengthMm", "maxCoolerHeightMm"],
};

function checkSupplement(part) {
  const missing = [];
  const check = (p, v) => {
    if (v === null || v === undefined) missing.push(p);
    else if (Array.isArray(v) && v.length === 0) missing.push(p);
  };
  for (const f of REQ_SPEC_FIELDS[part.category] ?? []) check(`specs.${f}`, part.specs?.[f]);
  // 契约 v1.6：releaseYear 为新增字段，但值可以是 null（= 年份未知），故只要求**键存在**
  if (!("releaseYear" in part)) missing.push("releaseYear（键必须存在；未知填 null）");
  for (const f of ["id", "category", "variantKey", "brand", "brandKey", "model", "modelKey", "sources", "updatedAt"]) {
    check(f, part[f]);
  }
  if (!Array.isArray(part.sources) || part.sources.length === 0 || !part.sources.every((s) => s.url && !/[?=]/.test(s.url))) {
    missing.push("sources(含合规 URL，禁止 ?/=)");
  }
  return missing;
}

function loadSupplement(openDbKeys) {
  if (!existsSync(SUPPLEMENT_DIR)) return { byCategory: new Map(), dropped: [] };
  const byCategory = new Map(); // categoryKey -> Part[]
  const dropped = [];
  for (const f of readdirSync(SUPPLEMENT_DIR).filter((x) => x.endsWith(".json")).sort()) {
    const category = f.replace(".json", "");
    const entries = JSON.parse(readFileSync(path.join(SUPPLEMENT_DIR, f), "utf8"));
    if (!Array.isArray(entries)) die(`cn-supplement/${f} 必须是 Part 数组`);
    for (const p of entries) {
      const missing = checkSupplement(p);
      if (missing.length > 0) {
        die(`cn-supplement ${p.id ?? f} 缺 [req] 字段：${missing.join("、")}（T-1.3 验收：补充条目必须完整）`);
      }
      if (openDbKeys.has(p.variantKey)) {
        dropped.push(p.id); // S2 > S3：撞键时权威优先，丢弃补充条目
        continue;
      }
      if (!byCategory.has(category)) byCategory.set(category, []);
      byCategory.get(category).push(p);
    }
  }
  return { byCategory, dropped };
}

// ------------------------------------------------------------- 主流程

const divergences = [];
function logDivergence(msg) {
  divergences.push(msg);
}

/**
 * 代际判定（契约 v1.6）。
 *
 * 🚨 **`year == null` 时返回 `"eol"` 是刻意的兜底，但它不表示"停产"**——
 * 只表示"上游没写年份"。要区分两者，消费端必须同时看 `releaseYear`：
 *   - `releaseYear === null` → 年份未知，lifecycle 无信息量
 *   - `releaseYear !== null && lifecycle === "eol"` → 确实停产
 * 实测：全库 11207 条 eol 全部源于年份缺失（含在售的 DeepCool AK620）。
 * 之所以保留 `eol` 兜底而非改成 null：`lifecycle` 类型在契约 v1.6 未变（避免破坏下游 switch），
 * 语义澄清靠 `releaseYear` 承担。
 */
function lifecycleOf(year, currentYear) {
  if (year == null) return "eol";
  if (year >= currentYear - 1) return "current";
  if (year === currentYear - 2) return "previous";
  return "eol";
}

async function main() {
  const args = process.argv.slice(2);
  const { file: tarballFile, fromCache, commit } = await resolveTarball(args);

  const extractDir = path.join(CACHE_DIR, "extract");
  const dbDir = extractTarball(tarballFile, extractDir);
  if (!fromCache) console.log(`上游 commit：${commit}`);

  const now = new Date();
  mkdirSync(OUT_DIR, { recursive: true });
  const builtAt = now.toISOString().replace("Z", "+00:00");
  const currentYear = now.getFullYear();
  // 🚨 fetchedAt 是「**数据获取时间**」，不是「构建时间」—— 语义如此，且这么写才可复现。
  //
  // 原实现写成 `builtAt`（构建那一刻），后果有二：
  //  ① 语义错：重建一次就声称"数据是刚抓的"，而数据其实来自更早下载的 tarball；
  //  ② **不可复现**：同一份 tarball 重建两次，12652 条目的 updatedAt/fetchedAt 全变，
  //     于是 `git diff` 永远有 2.5 万行噪声，无法用"重建后 diff 为空"证明数据未变
  //     （这也与 T-1.2 验收「可重复运行且结果确定」不符）。
  //
  // 改成「tarball 的获取时间」（优先取下载时记录的时间，回退 tarball mtime）后：
  // 同一份 tarball 反复构建立即字节一致。
  const fetchedAt = resolveDataFetchedAt(tarballFile);

  const counts = {};
  const droppedDup = { count: 0 };
  const unknownYear = { count: 0 };
  /** 上游 series 形如芯片组/家族/代数标签的条目（只统计，见 _meta.json 的 diagnostics） */
  const seriesFamily = { count: 0, samples: [] };
  const usedIds = new Set();
  const openDbKeys = new Set(); // OpenDB variantKey 全集（补充条目撞键检测在第二遍做）
  const allParts = [];
  const keptByCategory = new Map();

  for (const cat of CATEGORIES) {
    const key = CATEGORY_KEY[cat];
    const dir = path.join(dbDir, "open-db", cat);
    if (!existsSync(dir)) die(`上游缺少品类目录：${dir}`);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

    const parts = [];
    for (const f of files) {
      const raw = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
      const mapped = MAPPERS[cat](raw);
      const meta = raw.metadata ?? {};
      const year = mapped.lifecycleYear;
      if (year == null) unknownYear.count += 1;
      if (year != null && year < MIN_RELEASE_YEAR) continue; // 代际筛选（design/13 §0）

      let brandKey = slugify(meta.manufacturer ?? "");
      let brand = meta.manufacturer;
      if (!brandKey && meta.name) {
        // 品牌兜底：少数条目缺 manufacturer（实测 Palit 2025 在售 SKU），取名称首词并记分歧
        const firstRaw = String(meta.name).split(/\s+/)[0] ?? "";
        const first = slugify(firstRaw);
        if (first) {
          brandKey = first;
          brand = firstRaw;
          logDivergence(`品牌兜底自名称首词：${cat}/${f} → "${first}"（name=${meta.name}）`);
        }
      }
      // token 级合并（见 mergeByToken 注释）：series / chipset / variant 重叠时折叠，
      // 不再产出 "geforce-rtx-5060-ti-geforce-rtx-5060-ti-galax" 这类重复拼接条目。
      const modelKey =
        mergeByToken(meta.series, mapped.modelKeyExtra, meta.variant) || slugify(meta.name ?? "");
      if (!brandKey || !modelKey) {
        logDivergence(`跳过（brand/model 无法归一）：${cat}/${f} name=${meta.name}`);
        continue;
      }

      const disc = mapped.discriminator ?? "";
      const variantKey = `${key}:${brandKey}:${modelKey}${disc ? `:${disc}` : ""}`;
      const slug = [brandKey, modelKey, disc].filter(Boolean).join("-");

      // 上游数据质量诊断（只统计，不改写）：series 是否形如芯片组/家族/代数标签
      if (looksLikeFamilyLabel(String(meta.series ?? ""), String(meta.chipset ?? ""), key, modelKey)) {
        seriesFamily.count += 1;
        if (seriesFamily.samples.length < 30) {
          seriesFamily.samples.push(
            `${key}: series="${meta.series}" modelKey="${modelKey}" name=${String(meta.name ?? "").slice(0, 60)}`,
          );
        }
      }

      // 数据卫生（实测踩坑）：OpenDB 有极少数「垃圾条目」，如 brandKey=intel 且
      // modelKey=intel、或名字里品牌重复三次 —— 它们会吸引"只有品牌命中"的误配。
      // 🚨 过滤必须**窄**：modelKey 含品牌名是正常的（如 intel-xeon-e5），不得误删。
      const brandRepeats = String(meta.name ?? "")
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => slugify(w) === brandKey).length;
      if (modelKey.length < 3 || modelKey === brandKey || brandRepeats >= 3) {
        logDivergence(`跳过（疑似垃圾条目）：${cat}/${f} brand=${brandKey} modelKey=${modelKey} name=${meta.name}`);
        continue;
      }

      parts.push({
        id: `part-${key}-${slug}`,
        category: key,
        variantKey,
        brand,
        brandKey,
        model: meta.name ?? [meta.series, meta.variant].filter(Boolean).join(" "),
        modelKey,
        /**
         * 别名只收**部件号**（2026-10-14 收紧）。
         *
         * 🚨 此前还注入了 `meta.series` 与 `meta.variant` —— 收益为零（两者已完整进 modelKey：
         * `mergeByToken(series, modelKeyExtra, variant)`），风险却是实的：上游 `variant` 偶尔
         * 填的是**别的产品名**。实测 `motherboard:asus:b660` 的 variant = `B660 GAMING X AX DDR4`，
         * 那其实是**技嘉**的主板型号 —— 注入别名后，这条 ASUS 条目凭空多出一串它并不具备的型号词，
         * 于是同芯片组的标题更容易被它"吸"走（正是我们要消掉的磁场效应）。
         * 部件号是真实唯一的，且不会被别的产品名污染，所以保留。
         *
         * 🚨 但**不能只留部件号**：`aliases` 是契约里的 `[req]` 字段（空数组 = 缺失），
         * 实测有 **800 条**条目没有任何部件号 → 别名变空 → 全部被标成 incomplete
         * （缺口数 2717 → 3358）。所以补上上游 `name`（它是干净的完整产品名，
         * 不含被污染的 `variant`），保证别名永不为空。
         */
        aliases: [
          ...new Set(
            [...(meta.part_numbers ?? []), meta.name ?? meta.series ?? ""].filter(Boolean),
          ),
        ],
        specs: mapped.specs,
        lifecycle: lifecycleOf(year, currentYear),
        // 契约 v1.6：把发布年份**存进产物**（此前只用于筛选后即丢弃，导致下游
        // 无法区分「年份未知」与「已停产」）。null = 上游未提供。
        releaseYear: year ?? null,
        evidenceIds: [],
        sources: [
          {
            sourceId: "buildcores-opendb",
            url: `https://github.com/${REPO}/blob/main/open-db/${cat}/${f}`,
            fetchedAt,
            grade: "E2",
            authority: "S2-curated",
          },
        ],
        updatedAt: fetchedAt,
      });
    }

    // variantKey 去重（同键 = 同 SKU）；ID 冲突追加序号（usedIds 跨品类全局，确定性）
    const seen = new Set();
    const kept = [];
    for (const p of parts) {
      if (seen.has(p.variantKey)) {
        droppedDup.count += 1;
        continue;
      }
      seen.add(p.variantKey);
      let id = p.id;
      for (let n = 2; usedIds.has(id); n += 1) {
        id = `${p.id}-${n}`;
      }
      if (id !== p.id) logDivergence(`ID 冲突改写：${p.id} → ${id}`);
      p.id = id;
      usedIds.add(id);
      kept.push(p);
    }
    kept.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    counts[key] = kept.length;
    allParts.push(...kept);
    for (const p of kept) openDbKeys.add(p.variantKey);
    keptByCategory.set(key, kept);
    console.log(`${key.padEnd(12)} ${kept.length} 条（原始 ${files.length}）`);
  }

  // —— 中国型号补充（T-1.3）：撞键（S2>S3 权威优先）丢弃，其余写入 _cn-supplement.json ——
  const { byCategory: supplementByCategory, dropped: supplementDropped } = loadSupplement(openDbKeys);
  const supplementOut = [];
  for (const [key, entries] of supplementByCategory) {
    for (const p of entries) {
      let id = p.id;
      for (let n = 2; usedIds.has(id); n += 1) {
        id = `${p.id}-${n}`;
      }
      if (id !== p.id) logDivergence(`补充条目 ID 冲突改写：${p.id} → ${id}`);
      p.id = id;
      usedIds.add(id);
      supplementOut.push(p);
    }
  }
  supplementOut.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // 构建期断言（T-2.3 待办 ⑤）：不得产出「型号名重复拼接」条目。
  // 放在**任何写盘之前** —— 断言失败时不得留下半成品产物。
  // 这类条目会吸引误配（实测被它吸走过一条 T-2.3 的失败样本），而修在产物上是治标：
  // 断言留在构建器里，才能保证下次换上游数据时不会悄悄回来。
  const repeated = [...allParts, ...supplementOut].filter((p) => hasRepeatedTokenRun(p.modelKey));
  if (repeated.length > 0) {
    die(
      `产出 ${repeated.length} 条「型号名重复拼接」条目（构建器回归，应已修复）：\n  ` +
        repeated
          .slice(0, 5)
          .map((p) => p.variantKey)
          .join("\n  ") +
        `\n若上游出现新的重叠形态，请扩 mergeByToken 的处理，不要放宽本断言。`,
    );
  }

  writeFileSync(
    path.join(OUT_DIR, "_cn-supplement.json"),
    JSON.stringify({ version: "1.0.0-m1", updatedAt: fetchedAt, parts: supplementOut }, null, 2) + "\n",
  );
  for (const [key, kept] of keptByCategory) {
    writeFileSync(
      path.join(OUT_DIR, `${key}.json`),
      JSON.stringify(
        { version: "1.0.0-m1", updatedAt: fetchedAt, parts: kept },
        null,
        2,
      ) + "\n",
    );
  }
  console.log(
    `supplement   ${supplementOut.length} 条（另册 _cn-supplement.json；撞键丢弃 ${supplementDropped.length}）`,
  );

  const meta = {
    _note: "型号库构建元数据（T-1.2）。本文件与各品类 JSON 均为构建产物，勿手工编辑。",
    upstream: { repo: REPO, commit, license: "CC BY-NC-SA 4.0", mappingDoc: "docs/PROJECT.md#5-数据模型与契约" },
    builtAt,
    params: { minReleaseYear: MIN_RELEASE_YEAR, currentYear },
    lifecycleRule: "releaseYear >= currentYear-1 → current; == currentYear-2 → previous; else eol; null → eol",
    counts: {
      ...counts,
      total: allParts.length,
      supplement: supplementOut.length,
      droppedDuplicate: droppedDup.count,
      lifecycleUnknown: unknownYear.count,
    },
    divergences: divergences.slice(0, 100),
    /**
     * 上游数据质量诊断（**只统计、不改变构建结果**）。
     *
     * 🚨 `seriesLooksLikeFamily`：上游 `series` 字段有时填的是**芯片组/家族/代数标签**而不是产品系列，
     * 例如 `series="B660"`（芯片组）、`series="AMD A10"`（家族）、`series="Core i5 6000"`（代数）。
     * 这类条目的 `modelKey` 会退化成「芯片组/家族名」，而它**看起来完全正常**，
     * 于是会稳定吸走同芯片组/同家族的所有标题（实测 `微星B450-A PRO` 被吸到裸 `b450`）。
     * 本项仅为 M1 决策提供口径与规模，**不在构建期自动改写 modelKey**（会改变 variantKey 体系）。
     */
    diagnostics: {
      seriesLooksLikeFamily: {
        count: seriesFamily.count,
        note: "series 形如芯片组/家族/代数标签的条目数（启发式，含代数标签，偏保守口径；仅统计）",
        samples: seriesFamily.samples.slice(0, 20),
      },
    },
  };
  writeFileSync(path.join(OUT_DIR, "_meta.json"), JSON.stringify(meta, null, 2) + "\n");

  if (allParts.length < 300) {
    die(`产出 ${allParts.length} 条 < 300（T-1.2 验收）；放宽 MIN_RELEASE_YEAR 后重跑`);
  }

  console.log(`合计 ${allParts.length} 条 → ${path.relative(REPO_ROOT, OUT_DIR)}`);
}

main().catch((e) => die(e.stack ?? String(e)));
