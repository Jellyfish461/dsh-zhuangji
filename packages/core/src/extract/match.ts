/**
 * T-2.1 matchByTitle：商品标题 → Part（含置信度与候选）。
 *
 * 三层结构（10 号契约 §9 冻结签名 `matchByTitle(c, title): TitleMatch`）：
 *  ① **词典 / 规则**（本文件，确定性）：品牌字典、芯片型号正则、类目先验、容量/功率/频率抽取
 *  ② **LLM 结构化抽取**（可选钩子）：core 保持零 LLM 依赖；插件侧可通过 `options.llmExtract`
 *     注入模型抽取的字段（只抽字段、不做记忆），与 ① 的结果**合并后走同一套确定性判定**
 *  ③ **确定性消歧 + 规格交叉校验**：候选打分、规格冲突硬拒绝（不同 variantKey 绝不合并）
 *
 * 🚨 铁律（契约 §2.2）：**两个 variantKey 不同的型号永远不可视为同一个东西。**
 *  - 「RTX 5070 Ti 16G 魔刃 OC」与「RTX 5070 Ti 金属大师」→ 不同 SKU
 *  - 「TiPro9000 2TB」与「1TB」→ 不同；「FOCUS GX-850」与「GX-750」→ 不同
 *  低置信度时**不猜**：`partId: null` + 保留 `rawText` + 给出候选供用户确认。
 */

import type {
  Catalog,
  Category,
  MatchCandidate,
  MatchConfidence,
  Part,
  TitleMatch,
} from "../model/index.ts";
import { BRAND_ALIASES } from "./brand-aliases.ts";

/** ① 抽取出的结构化字段（也写入 TitleMatch.extracted，供调试） */
export interface ExtractedFields {
  category: Category | null;
  brandKey: string | null;
  /** GPU 芯片型号（归一化，如 "rtx5070ti"） */
  chipsetNorm?: string;
  /** CPU 型号 token（如 "9800x3d"） */
  cpuModel?: string;
  vramGb?: number;
  capacityGb?: number;
  wattageW?: number;
  speedMts?: number;
  kitCount?: number;
  perStickGb?: number;
  memoryType?: "DDR4" | "DDR5";
  casLatency?: number;
  radiatorMm?: number;
  coolerType?: "air" | "aio";
  formFactor?: string;
  /** CPU / 主板插槽（由型号命名确定性推导，如 i5-14490F → LGA1700） */
  cpuSocket?: string;
  mbSocket?: string;
  mbFormFactor?: "ATX" | "MATX" | "ITX" | "EATX";
  /** 电源 80Plus 等级（白牌/铜牌/金牌/白金牌/钛金牌） */
  psuEfficiency?: string;
  psuModular?: "full" | "semi" | "none";
  /** 存储接口（仅在原文明确写 NVMe/M.2/SATA 时抽取） */
  storageInterface?: "NVMe" | "SATA";
  /** 归一化后的可比较 token（型号关键词） */
  tokens: string[];
}

export interface MatchOptions {
  /** ② 可选的 LLM 抽取钩子：返回额外字段（只抽字段，不做判断）。core 不依赖任何 LLM SDK */
  llmExtract?: (title: string) => Partial<ExtractedFields> | null;
  /** 判定阈值（可调，默认见 DEFAULT_THRESHOLDS） */
  thresholds?: Partial<Thresholds>;
  /**
   * 候选池类目提示（可选）。
   *
   * 🚨 调用方**已经知道**类目时务必传：配置单里每一项本来就有 `category`（LLM 按 skill 填的），
   * 用它限定候选池比"从标题猜类目"可靠得多 —— 实测类目先验依赖"散热器/机箱/电源"这类中文词，
   * 而**商品标题通常不写**，于是真实采集标题上的类目正确率是
   * cooler **0%** / case **0%** / storage 16% / motherboard 18% / psu 26%。
   *
   * 语义：**提示，不是强制**。提示类目在库中不存在（如 `monitor` / `keyboard_mouse`），
   * 或该池内一个候选都不过线时，会依次回退到「标题抽取的类目」→「全库」，
   * 因此不会因调用方给错类目而丢召回。
   */
  category?: Category | null;
}

export interface Thresholds {
  /** ≥ 此分且与次高名的分差 ≥ margin → high */
  high: number;
  /** ≥ 此分 → low（给出候选）；低于此分 → none */
  low: number;
  /** 与次高名的最小分差（分差过小视为歧义，降级为 low） */
  margin: number;
  /** 达到此分且规格全部交叉校验通过 → exact */
  exact: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { exact: 88, high: 62, low: 40, margin: 8 };

// ------------------------------------------------------------------ 归一化

/** 全角→半角、小写、去商标符、折叠空白 */
export function normalizeTitle(s: string): string {
  return s
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000]/g, " ")
    .toLowerCase()
    .replace(/[™®©]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 芯片/型号关键词归一：只留字母数字（"RTX 5070 Ti" → "rtx5070ti"） */
function keyify(s: string): string {
  return normalizeTitle(s).replace(/[^a-z0-9]+/g, "");
}

/**
 * 分词：ASCII 片段与中文词组**分开**切（"航嘉WD750K全模块" 必须切成 航嘉/全模块/wd750k，
 * 否则中英混排会粘成一个 token，关键词重叠全丢）。
 *
 * 🚨 长度门槛是 **2**，不是 3（2026-10-14 修）。
 * 原实现写 `>= 3`，把 SKU 区分里最要命的两个 token 丢掉了：
 *   · `oc` —— "GAMING TRIO" 与 "GAMING TRIO **OC**" 只差这一词，丢掉后两者在打分上完全平局，
 *     平局消歧又找不到「标题支持的区分词」→ 实测 `微星…8G GAMING TRIO OC` 被判歧义而拒答；
 *   · `8g` / `ti` —— 显存与 Ti 后缀同理。
 * 旁证：`GENERIC_TOKENS` / `NOISE_TOKENS` 里本来就登记着 `oc` / `bt` / `v2` / `v3`，
 * 说明作者本意就是要这些 2 字符 token —— 因为门槛写成 3，它们全是**死代码**。
 *
 * 🚨 但仍**不是无条件放行所有 2 字符 token**：放宽到 2 之后实测 `gx` 这类
 * 无区分度的系统短词也会进入重叠，把 `海韵 FOCUS GX-750 750W 金牌电源` 这种
 * **只说了系列、没说颜色/版本**的标题抬过阈值，误配到具体的 WHITE 版本 SKU
 * （原本正确拒答）。所以短的只放行**有 SKU 区分意义的**一批（见 SHORT_TOKEN_RE）。
 */
/**
 * 放行的短 token。
 *
 * 🚨 2026-10-18 追加 `(?=.*[a-z])(?=.*\d).{2}` —— 即**同时含字母与数字的 2 字符词**。
 * 这类词几乎总是型号/规格代码，而不是噪声：`d4`/`d5`（主板 DDR 代际后缀）、`x6`/`x7`
 * （长城电源型号）、`a4`/`h5` 等。
 * 实测漏网：`华硕PRIME B760M-K D4` 的 `d4` 被丢掉后，`prime-b760m-k` 与
 * `prime-b760m-k-d4` 两条候选**完全无法区分** → 拒答。
 */
const SHORT_TOKEN_RE = /^(oc|ti|xt|se|bt|v[0-9]|[1-9]x|\d{1,2}g|(?=.*[a-z])(?=.*\d).{2})$/;
function tokenize(s: string): string[] {
  const ascii = s.split(/[^a-z0-9]+/).filter((x) => x.length >= 3 || SHORT_TOKEN_RE.test(x));
  const cjk = s.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  /**
   * 芯片型号的「粘连写法归一」：标题常写 `RTX5070TI`（一个 token），
   * 而库里的型号名写 `RTX 5070 Ti`（分词后是 `rtx`/`5070`/`ti` 三个 token）。
   *
   * 🚨 不归一的后果（2026-10-14 实测）：`rtx5070ti` 这个粘连 token 只出现在
   * **个别条目的别名**里（如 PRIME 的 `PRIME-RTX5070TI-16G`）。它于是被当成
   * 「区分词」——华硕 TUF 的**普通版**靠别名里的粘连写法把 **OC 版**「排除」掉，
   * 两者分数与支持度双双平局 → `TUF-RTX5070TI-O16G` 误配到非 OC 版本。
   * 两侧都补上粘连形式后，粘连 token 不再是某一条独有的「区分词」。
   */
  const glued: string[] = [];
  for (const m of s.matchAll(/(rtx|gtx|rx)\s?(\d{3,4})\s?(ti|super|xtx|xt|gre|x)?/gi)) {
    const g = `${m[1]}${m[2]}${m[3] ?? ""}`.toLowerCase();
    if (g.length >= 6) glued.push(g);
  }
  /**
   * 主板/显卡的「芯片代号 + 单字母后缀」也做粘连归一（`B850-E` → `b850e`、`B550-F` → `b550f`）。
   *
   * 🚨 为什么要归一到**5 个字符**：分词门槛是 2 字符，单字母后缀（`-E` / `-F` / `-A`）本来就会被丢掉，
   * 于是 `ROG STRIX B850-E GAMING WIFI` 与 `B850-A` / `B850-F` 在打分上完全平局 → 拒答。
   * 这是 2026-10-14 由**新采集样本**发现的（`tools/annotate-suggest.mjs` 独立标注出该 SKU 后，
   * 发现匹配器拒答它），与已修的 ASUS `-O16G` 属同一族问题。
   */
  // 允许芯片代号后带 0–2 个尾字母（`B760M-K` → `b760mk`），否则「芯片组+M」的板型
  // 与它的单字母后缀变体无法区分（实测 `PRIME B760M-K` vs `PRIME B760M-K D4`）。
  for (const m of s.matchAll(/([a-z]\d{2,4}[a-z]{0,2})\s?-\s?([a-z])(?![a-z0-9])/gi)) {
    glued.push(`${m[1]}${m[2]}`.toLowerCase());
  }
  return [...new Set([...ascii, ...glued, ...cjk])];
}

// ------------------------------------------------------- ① 词典与规则抽取

// GPU 芯片：NVIDIA rtx/gtx、AMD rx、Intel arc（A380/B580 这类"字母+3位数字"）
const GPU_CHIPSET_RE =
  /\b(rtx|gtx|rx)\s?(\d{3,4})\s?(ti|super|xtx|xt|gre|x)?\b|\barc\s?([ab])(\d{3})\b/i;
// CPU 型号：数字 + **必带后缀**（9800X3D / 14600KF / 265KF / 245K）。
// 🚨 不允许裸 4 位数（"6000" 是内存频率、"32GB" 是容量，不是 CPU 型号 —— 实测误命中过）
const CPU_MODEL_RE = /\b(\d{3,5})\s?(x3d|xt|ks|kf|k|f|t|g|x|ge|h|hx)\b/;
// CPU 家族：注意尾部**不能**加 \b —— "i5 12600KF" 里数字后紧跟字母，\b 不成立（实测整类目判定失效）
const CPU_FAMILY_RE = /(ryzen|threadripper|core ultra|core i[3579]|i[3579][- ]?\d{3,5})/;
/**
 * 主板芯片组。
 *
 * 🚨 尾部允许**一个可选字母**（2026-10-18 修）：`B850M` / `B450M` / `B760M` 这类
 * 「芯片组 + M(icro-ATX)」写法极常见，而原来的 `\b(...)\b` 在 `B850M` 上**不成立**
 * （`0` 与 `M` 都是 word 字符，中间没有边界）→ 芯片组抽取失败 → 候选池退回全库，
 * 同品牌别的主板（甚至别的芯片组）都会进池。实测 `技嘉B850M AORUS ELITE WIFI6E ICE`
 * 因此把一块 **B650** 主板也当成了候选。
 */
const MB_CHIPSET_RE =
  /\b(x870e|x870|b850|b840|b650e|b650|a620a|a620|z890|b860|h810|z790|b760|h610|x670e|x670|b550|b450)(?:[a-z](?![a-z0-9]))?(?![a-z0-9])/;
const DDR_RE = /\bddr\s?([45])\b/;
const SPEED_RE = /\bddr\s?[45][- ]?(\d{4})\b/;
/** 裸频率 + 时序写法："3200 C16"（内存标题最常见，且不依赖 "DDR4" 字样） */
const SPEED_CL_RE = /\b(\d{4})\s?c(\d{1,2})\b/;
const CAP_GB_RE = /(\d+)\s?gb/;
const CAP_TB_RE = /(\d+(?:\.\d+)?)\s?tb/;
const WATT_RE = /\b(\d{3,4})\s?w\b/;
const RADIATOR_RE = /\b(120|240|280|360|420)\s?(mm)?\s?(冷排|radiator|水冷)?\b/;
const SSD_RE = /(ssd|nvme|m\.?2|固态)/;
const PSU_RE = /(电源|psu|80\s?plus|金牌|白金牌|铜牌|全模组|atx\s?3)/;
const CASE_RE = /(机箱|中塔|全塔|matx机箱|itx机箱|eatx机箱)/;
// 🚨 中文关键词不要加 \b：CJK 不是 \w，\b 在中文两侧永不成立（实测踩过，整类目判定失效）
const COOLER_RE = /(风冷|水冷|散热器|散热|冷排|扣具)/;
const MB_CAT_RE = /(主板|motherboard)/;
const MEM_CAT_RE = /(内存|ram|内存条)/;
const GPU_CAT_RE = /(显卡|显存|graphics card)/;
const CPU_CAT_RE = /(处理器|cpu|盒装|散片)/;
const MONITOR_RE = /(显示器|monitor|\d{2}\s?英寸)/;
const KB_RE = /(键盘|鼠标|键鼠)/;
const USE_RE = /(二手|拆机|工包|散片)/;

/** 主板芯片组 → CPU 插槽（只覆盖本项目型号库里真实存在的桌面芯片组） */
const MB_SOCKET: Record<string, string> = {
  z790: "LGA1700",
  b760: "LGA1700",
  h610: "LGA1700",
  z890: "LGA1851",
  b860: "LGA1851",
  h810: "LGA1851",
  x870e: "AM5",
  x870: "AM5",
  b850: "AM5",
  b840: "AM5",
  b650e: "AM5",
  b650: "AM5",
  a620a: "AM5",
  a620: "AM5",
  x670e: "AM5",
  x670: "AM5",
  b550: "AM4",
  b450: "AM4",
};

/**
 * CPU 型号 → 插槽。
 *
 * 🚨 只认**有明确代际边界**的桌面型号；认不出就返回 null（不猜）。
 * 这样即使型号库没有这条 SKU，CPU↔主板插槽检查也能跑。
 */
function inferCpuSocket(model: string, text: string): string | null {
  const explicit = /\b(lga\s?1700|lga\s?1851|am5|am4)\b/i.exec(text);
  if (explicit) return explicit[1].toUpperCase().replace(/\s+/g, "");
  // Intel 12/13/14 代桌面（12400 / 13600KF / 14490F）
  if (/^1[2-4]\d{3}(?:k|kf|ks|f|t)?$/.test(model)) return "LGA1700";
  // Intel Core Ultra 200S（245K / 265KF / 285K）
  if (/^2\d{2}(?:k|kf|ks|f)?$/.test(model)) return "LGA1851";
  // AMD AM5：7000/8000G/9000
  if (/^(?:7[6-9]\d{2}|8\d{3}|9\d{3})(?:x3d|xt|xtx|x|ge|g)?$/.test(model)) return "AM5";
  // AMD AM4：3000/5000
  if (/^(?:3\d{3}|5\d{3})(?:x3d|xt|x|ge|g)?$/.test(model)) return "AM4";
  return null;
}

/** 电源效率文字 → 统一写法（与型号库的 `80Plus Gold` 风格一致） */
function psuEfficiencyOf(text: string): string | null {
  if (/钛金/.test(text)) return "80Plus Titanium";
  if (/白金牌|白金/.test(text)) return "80Plus Platinum";
  if (/金牌/.test(text)) return "80Plus Gold";
  if (/银牌/.test(text)) return "80Plus Silver";
  if (/铜牌/.test(text)) return "80Plus Bronze";
  if (/白牌/.test(text)) return "80Plus White";
  return null;
}

/** 从标题抽取字段（纯规则，确定性） */
export function extractFields(
  title: string,
  brandDict: ReadonlyMap<string, string>,
  categoryHint: Category | null = null,
): ExtractedFields {
  const t = normalizeTitle(title);
  const f: ExtractedFields = { category: null, brandKey: null, tokens: [] };
  /** 分词阶段之外**额外认定**的 token（如 ASUS 压缩后缀里的 oc）。最后与分词结果合并去重。 */
  const extraTokens: string[] = [];

  // 品牌：以型号库的 brandKey + 中文品牌名共同构成字典。
  // 🚨 取「出现位置最左」的别名（品牌名几乎总在标题开头），同位置再取更长的 ——
  // 只看长度会让系列名/短品牌截胡（实测 "Ultra" 抢在 "七彩虹" 前面，整条标题废掉）。
  const compact = t.replace(/\s+/g, "");
  let bestIdx = Number.POSITIVE_INFINITY;
  let bestLen = 0;
  for (const alias of brandDict.keys()) {
    if (alias.length < 2) continue;
    const idx = t.indexOf(alias);
    const compactIdx = idx < 0 ? compact.indexOf(alias.replace(/\s+/g, "")) : -1;
    const at = idx >= 0 ? idx : compactIdx;
    if (at < 0) continue;
    if (at < bestIdx || (at === bestIdx && alias.length > bestLen)) {
      bestIdx = at;
      bestLen = alias.length;
      f.brandKey = brandDict.get(alias) ?? null;
    }
  }

  // GPU 芯片
  const gpu = GPU_CHIPSET_RE.exec(t);
  if (gpu) {
    f.chipsetNorm = gpu[4]
      ? keyify(`arc ${gpu[4]}${gpu[5]}`)
      : keyify(`${gpu[1]} ${gpu[2]} ${gpu[3] ?? ""}`);
    f.category ??= "gpu";
  }
  // CPU 型号
  const cpuModel = CPU_MODEL_RE.exec(t);
  if (cpuModel) {
    f.cpuModel = keyify(`${cpuModel[1]}${cpuModel[2]}`);
    const socket = inferCpuSocket(f.cpuModel, t);
    if (socket !== null) f.cpuSocket = socket;
  }
  if (CPU_FAMILY_RE.test(t)) f.category ??= "cpu";
  // 主板芯片组
  const mb = MB_CHIPSET_RE.exec(t);
  if (mb) {
    f.chipsetNorm ??= keyify(mb[1]);
    f.mbSocket = MB_SOCKET[keyify(mb[1])];
    if (/\b[a-z]\d{3,4}m(?![a-z0-9])/i.test(t)) f.mbFormFactor = "MATX";
    else if (/eatx/i.test(t)) f.mbFormFactor = "EATX";
    else if (/\bitx\b/i.test(t)) f.mbFormFactor = "ITX";
    f.category ??= "motherboard";
  }
  // 内存
  const ddr = DDR_RE.exec(t);
  if (ddr) {
    f.memoryType = `DDR${ddr[1]}` as "DDR4" | "DDR5";
    f.category ??= "memory";
  }
  // 主板型号后缀 D4/D5（华硕 B760M-F D4）——只在已知是主板时启用，避免把别的 D4 当内存代数
  if (
    f.memoryType === undefined &&
    (categoryHint === "motherboard" || f.category === "motherboard")
  ) {
    const d4 = /\bd([45])\b/.exec(t);
    if (d4) f.memoryType = `DDR${d4[1]}` as "DDR4" | "DDR5";
  }
  const speed = SPEED_RE.exec(t);
  if (speed) f.speedMts = Number.parseInt(speed[1], 10);
  const speedCl = SPEED_CL_RE.exec(t);
  if (speedCl) {
    f.speedMts ??= Number.parseInt(speedCl[1], 10);
    f.casLatency = Number.parseInt(speedCl[2], 10);
  } else if (categoryHint === "memory") {
    // 只在已确认是内存时认裸频率（避免把显卡型号里的 4 位数当频率）
    const bare =
      /\b(2400|2666|2933|3000|3200|3600|3733|4000|4266|4400|4800|5200|5600|6000|6200|6400|6600|6800|7000|7200|7600|8000)\b/.exec(
        t,
      );
    if (bare) f.speedMts ??= Number.parseInt(bare[1], 10);
  }
  // 套装：同时支持 "2×8GB" 与中文标题常见的 "8G×2"
  const kitA = /(\d+)\s?[x×*]\s?(\d+)\s?g(?:b)?\b/.exec(t);
  const kitB = /(\d+)\s?g(?:b)?\s?[x×*]\s?(\d+)\b/.exec(t);
  if (kitA) {
    f.kitCount = Number.parseInt(kitA[1], 10);
    f.perStickGb = Number.parseInt(kitA[2], 10);
  } else if (kitB) {
    f.perStickGb = Number.parseInt(kitB[1], 10);
    f.kitCount = Number.parseInt(kitB[2], 10);
  }
  // 容量（TB 优先于 GB：先匹配 TB 再匹配 GB，避免 "2TB" 被 GB 规则吃掉）
  const tb = CAP_TB_RE.exec(t);
  if (tb) f.capacityGb = Math.round(Number.parseFloat(tb[1]) * 1000);
  else {
    const gb = CAP_GB_RE.exec(t);
    if (gb) f.capacityGb = Number.parseInt(gb[1], 10);
  }
  // 显存（GPU）：上下文是显卡且容量 ≤ 48 时视为显存。
  // 🚨 还要认 "16G"/"8G" 这种省略 b 的写法（实测：ZOL 标题大量如此，
  // 不认就会因"显存未提及"而把 16G 版与 8G 版判为歧义 → 全部拒答）
  if (f.category === "gpu") {
    if (f.capacityGb !== undefined && f.capacityGb <= 48) {
      f.vramGb = f.capacityGb;
    } else {
      const g = /\b(\d{1,2})\s?g(?:b)?\b/.exec(t);
      if (g) {
        const n = Number.parseInt(g[1], 10);
        if (n >= 4 && n <= 48) f.vramGb = n;
      }
      // ASUS 压缩写法："TUF-RTX5070TI-O16G" 里的 "-O16G" = OC + 16G
      const asusOc = /-[a-z]{0,4}o(\d{1,2})g\b/i.exec(t);
      if (asusOc) {
        const n = Number.parseInt(asusOc[1], 10);
        if (n >= 4 && n <= 48) {
          f.vramGb = n;
          // 让 OC 版本拿到「标题支持的区分词」。
          // 🚨 2026-10-14 修：原先这里是 `f.tokens.push("oc")`，但函数末尾会执行
          // `f.tokens = tokenize(t)` **整体覆盖** —— 这一行等于没写（死代码）。
          // 实测后果：`华硕TUF-RTX5070TI-O16G` 因拿不到 oc 证据，误配到非 OC 的
          // `tuf-gaming-geforce-rtx-5070-ti`。改为收集到 extraTokens，末尾合并。
          extraTokens.push("oc");
        }
      }
    }
  }
  // 功率
  const w = WATT_RE.exec(t);
  if (w) {
    f.wattageW = Number.parseInt(w[1], 10);
    if (f.category === null && f.wattageW >= 300) f.category = "psu";
  }
  if (categoryHint === "psu" || f.category === "psu") {
    const eff = psuEfficiencyOf(t);
    if (eff !== null) f.psuEfficiency = eff;
    if (/全模组/.test(t)) f.psuModular = "full";
    else if (/半模组/.test(t)) f.psuModular = "semi";
    else if (/直出|非模组/.test(t)) f.psuModular = "none";
  }
  // 冷排
  const rad = RADIATOR_RE.exec(t);
  if (rad && (t.includes("冷排") || t.includes("水冷") || t.includes("散热"))) {
    f.radiatorMm = Number.parseInt(rad[1], 10);
  }
  // 类目先验（关键词）
  if (f.category === null) {
    if (SSD_RE.test(t) || (f.capacityGb !== undefined && /硬盘|存储/.test(t)))
      f.category = "storage";
    else if (COOLER_RE.test(t)) f.category = "cooler";
    else if (PSU_RE.test(t)) f.category = "psu";
    else if (CASE_RE.test(t)) f.category = "case";
    else if (MEM_CAT_RE.test(t)) f.category = "memory";
    else if (MB_CAT_RE.test(t)) f.category = "motherboard";
    else if (GPU_CAT_RE.test(t)) f.category = "gpu";
    else if (CPU_CAT_RE.test(t)) f.category = "cpu";
    else if (MONITOR_RE.test(t)) f.category = "monitor";
    else if (KB_RE.test(t)) f.category = "keyboard_mouse";
  }
  if (t.includes("水冷") || t.includes("一体式") || t.includes("冷排")) f.coolerType = "aio";
  else if (
    t.includes("风冷") ||
    t.includes("热管") ||
    t.includes("单塔") ||
    t.includes("双塔") ||
    t.includes("塔式")
  )
    f.coolerType = "air";
  if (categoryHint === "storage" || f.category === "storage") {
    if (/nvme|m\.?2/.test(t)) f.storageInterface = "NVMe";
    else if (/sata/.test(t)) f.storageInterface = "SATA";
  }

  /**
   * PSU：型号里的 3–4 位数通常就是额定瓦数（`FOCUS GX-850` / `RM1000x` / `WD750K`）。
   *
   * 🚨 只在**已判定为电源**且没有显式 `850W` 写法时启用；范围限定 300–2000，
   * 避免把 `120mm 风扇`（120 < 300）、`80+`（两位）、`ATX3.1` 之类误当瓦数。
   * 抽到的值仍只是**声明值**（authority=unknown），不会冒充官方数据。
   */
  if (f.category === "psu" && f.wattageW === undefined) {
    for (const m of t.matchAll(/\b(\d{3,4})\b/g)) {
      const n = Number.parseInt(m[1], 10);
      if (n >= 300 && n <= 2000) {
        f.wattageW = n;
        break;
      }
    }
  }

  // 型号关键词 token（用于重叠打分）：ASCII 片段 + 中文词组（"魔刃"/"幻镜" 这类系列名）
  // 合并 extraTokens 并去重，避免上面那段「先 push 再被覆盖」的坑重演。
  f.tokens = [...new Set([...tokenize(t), ...extraTokens])];
  if (USE_RE.test(t)) f.tokens.push("$used");
  return f;
}

// --------------------------------------------------- ③ 消歧与规格交叉校验

/** 芯片键归一：去掉厂商填充词（GeForce/Radeon/NVIDIA/AMD/Intel），
 *  使 "GeForce RTX 5060" 与标题的 "RTX 5060" 可比；**必须精确相等** ——
 *  实测用 includes 会把 "RTX 5060 Ti" 当成 "RTX 5060"（Ti 是不同 SKU） */
function chipsetKey(part: Part): string | null {
  const raw = (part.specs as unknown as Record<string, unknown>).chipset;
  if (typeof raw !== "string") return null;
  return keyify(raw).replace(/^(geforce|radeon|nvidia|amd|intel)/, "");
}

interface Scored {
  part: Part;
  score: number;
  why: string[];
  /** 规格冲突：与抽取字段矛盾 → 硬拒绝（防止把 8G 的价格挂到 16G 上） */
  conflict: string | null;
  /** 是否有「型号级证据」（芯片/CPU 型号、型号键整体命中、非噪声字母词重叠）。
   *  仅品牌命中不给 partId —— 那等于"猜一个同品牌型号" */
  evidence: boolean;
  /** 强信号计数（芯片命中 / CPU 型号命中 / 型号键整体命中 / 字母词重叠），用于定级 */
  strong: number;
  /**
   * 「候选型号键里、标题里没有的**内容词**」个数。
   *
   * 🚨 只用于**平局裁决**，不参与打分（2026-10-18）。
   * 为什么不当成扣分：扣分会让正确候选跌破阈值。反例 —— `海韵 FOCUS GX-850 White 850W 金牌`
   * 的正确条目名里多一个 `ATX3`，一扣分就从"命中"变成"拒答"。
   * 而作为平局裁决它正好解决问题：`X870 AORUS ELITE WIFI7` 与 `…WIFI7 ICE` 同分同支持度，
   * 但后者的 `ice` 是标题没有的多余词 → 前者胜出。
   */
  extra: number;
}

/**
 * 规格型 token（频率/容量/功率）：匹配它们只说明规格相同，不构成「型号证据」。
 *
 * 🚨 第三分支 `\d{1,2}g` 是 2026-10-14 补的：分词门槛降到 2 之后，`8g` / `16g` 这类
 * **省略 b 的显存写法**会开始参与重叠。它们含数字，若不在此排除，就会被算作
 * 「带数字的型号证据」，让一个只说"8G"、没说系列的标题也拿到型号级证据，稀释证据门槛。
 * 显存该由 `vramGb` 走规格交叉校验，不该当型号词。
 */
const SPEC_TOKEN_RE = /^(\d{3,4}(gb|tb|w)|d{0,1}\d{4}|\d{1,2}g)$/;

/** 区分词噪声表：只排除「通用词」——**颜色/后缀必须保留**（white/black 正是 SKU 区分维度） */
const GENERIC_TOKENS = new Set([
  "the",
  "and",
  "with",
  "for",
  "new",
  "version",
  "series",
  "edition",
  "plus",
  "pro",
  "max",
  "gaming",
  "gamer",
  "game",
  "oc",
  "argb",
  "rgb",
  "atx",
  "matx",
  "itx",
  "eatx",
  "wifi",
  "bt",
  "显卡",
  "主板",
  "内存",
  "电源",
  "机箱",
  "散热",
  "散热器",
  "处理器",
  "固态",
  "硬盘",
  "电脑",
  "全新",
  "盒装",
]);

/**
 * 强系列词：标题写明系列时，候选必须属于同一系列。
 *
 * 反例（真实会话）：`华硕 TUF GAMING B850M-PLUS WIFI7` 曾被匹配到
 * `ASUS ROG STRIX B850-A GAMING WIFI7 NEO`（ATX）——品牌/芯片/ WIFI7 都命中，
 * 但 TUF 与 ROG 是不同系列，随后被当成 ATX 主板报出「装不进 MATX 机箱」的假硬伤。
 */
const SERIES_TOKENS = new Set([
  "tuf",
  "rog",
  "strix",
  "prime",
  "proart",
  "aorus",
  "mag",
  "mpg",
  "meg",
  "suprim",
]);

/** 主板型号里紧跟在芯片组后的“非型号”词：遇到它们就不再做后缀比对 */
const MB_SUFFIX_STOP_TOKENS = new Set([
  "gaming",
  "gamer",
  "game",
  "wifi",
  "wifi6",
  "wifi6e",
  "wifi7",
  "d4",
  "d5",
  "ddr4",
  "ddr5",
  "atx",
  "matx",
  "itx",
  "eatx",
  "am4",
  "am5",
  "lga1700",
  "lga1851",
  "lga1200",
  "argb",
  "rgb",
  "new",
  "version",
  "series",
  "edition",
  "主板",
  "电脑",
]);

/**
 * 主板型号后缀比对。
 *
 * 反例（真实会话）：`华硕 B760M-F D4` 被匹配到 `ROG STRIX B760-G GAMING WIFI D4`，
 * 两者都是 B760/MATX/D4，但 `-F` 与 `-G` 是不同 SKU；随后会拿错主板的规格去跑规则。
 * 规则：标题里的芯片组 token（如 `b760m`）必须原样出现在候选里；紧跟其后的型号后缀
 * （如 `f` / `plus` / `k`）也必须在候选里出现，除非它是 gaming/wifi/d4 这类非型号词。
 */
function motherboardModelConflict(f: ExtractedFields, candTokens: Set<string>): string | null {
  if (f.chipsetNorm === undefined) return null;
  const chipIndex = f.tokens.findIndex((t) => /^[a-z]\d{3,4}[a-z]{0,3}$/.test(t));
  if (chipIndex < 0) return null;
  const chipToken = f.tokens[chipIndex];
  if (!candTokens.has(chipToken)) {
    return `主板型号不符：标题 ${chipToken}`;
  }
  const suffix = f.tokens[chipIndex + 1];
  if (suffix === undefined || MB_SUFFIX_STOP_TOKENS.has(suffix) || SERIES_TOKENS.has(suffix)) {
    return null;
  }
  if (!candTokens.has(suffix)) {
    return `主板型号后缀不符：标题 ${chipToken}-${suffix}`;
  }
  return null;
}

/**
 * 厂商/芯片填充词：几乎每条同芯片标题都会写（或都不写），**不能算「候选多余的内容词」**。
 * 例：标题写 `影驰 RTX 5070 Ti EX Gamer`（没有 "GeForce"），而库里型号键是
 * `geforce-rtx-5070-ti-galax` —— 若把 `geforce` 当成多余词扣分，会误伤正确候选。
 */
const VENDOR_FILLER_TOKENS = new Set([
  "geforce",
  "radeon",
  "nvidia",
  "amd",
  "intel",
  "rtx",
  "gtx",
  "rx",
  "arc",
  "ti",
  "super",
  "xt",
  "xtx",
  "gre",
]);

/**
 * 中文的**类别/属性词**：出现它们不代表「标题指了一个系列」。
 *
 * ⚠️ 颜色词（白色/黑色）特意列入：库里的颜色是 ASCII（`White`/`Black`），中文颜色词
 * 匹配不上任何候选；若不排除，会因"颜色词落空"而误判。
 */
const CJK_ATTRIBUTE_TOKENS = new Set([
  "风冷",
  "水冷",
  "冷排",
  "扣具",
  "散热",
  "散热器",
  "机箱",
  "主板",
  "内存",
  "电源",
  "显卡",
  "显存",
  "固态",
  "硬盘",
  "处理器",
  "显示器",
  "键鼠",
  "键盘",
  "鼠标",
  "风扇",
  "一体式",
  "全模组",
  "半模组",
  "直出",
  "金牌",
  "银牌",
  "铜牌",
  "白金牌",
  "钛金牌",
  "认证",
  "盒装",
  "散片",
  "二手",
  "拆机",
  "全新",
  "公版",
  "非公",
  "白色",
  "黑色",
  "银色",
  "灯条",
  "套装",
  "限量版",
  "版",
  "款",
]);

/**
 * 判断一个中文 token 是否**只由属性词拼成**。
 *
 * 🚨 必须「剥离」而不是「查表」：分词用贪婪的 `[\u4e00-\u9fff]{2,}`，
 * `风冷散热器` / `金牌全模组电源` 各自是一个 token，精确查表必然漏。
 * 且必须**按词长降序**剥离，否则 `散热` 会先于 `散热器` 吃掉，留下孤字 `器`。
 */
function isAttributeOnlyCjk(tok: string): boolean {
  let rest = tok;
  for (const w of [...CJK_ATTRIBUTE_TOKENS].sort((a, b) => b.length - a.length)) {
    rest = rest.split(w).join("");
  }
  return rest.length === 0;
}

/** 区分词噪声表：只排除**纯填充词**——OC/Pro/Gaming/颜色这些是真实系列/版本标识，必须保留
 *（实测：把 gaming/oc 当噪声 → "GAMING OC" 无法与 "AERO OC"/"TRIO" 区分，误配无法被拦截） */
const FILLER_TOKENS = new Set([
  "the",
  "and",
  "with",
  "for",
  "new",
  "version",
  "series",
  "edition",
  "atx",
  "matx",
  "itx",
  "eatx",
  "bt",
  "显卡",
  "主板",
  "内存",
  "电源",
  "机箱",
  "散热",
  "散热器",
  "处理器",
  "固态",
  "硬盘",
  "电脑",
  "全新",
  "盒装",
]);

/** 无区分度的常见词：命中它们不算「型号证据」（避免仅凭品牌+通用词就给出 partId） */
const NOISE_TOKENS = new Set([
  "oc",
  "argb",
  "rgb",
  "wifi",
  "bt",
  "v2",
  "v3",
  "plus",
  "pro",
  "max",
  "gaming",
  "gamer",
  "game",
  "black",
  "white",
  "silver",
  "gold",
  "gray",
  "grey",
  "red",
  "blue",
  "green",
  "pink",
  "edition",
  "the",
  "and",
  "with",
  "for",
  "new",
  "version",
  "series",
  "atx",
  "matx",
  "itx",
  "eatx",
  "显卡",
  "主板",
  "内存",
  "电源",
  "机箱",
  "散热",
  "散热器",
  "处理器",
  "固态",
  "硬盘",
  "电脑",
  "全新",
  "盒装",
]);

/**
 * 规格交叉校验（返回冲突说明；null = 不冲突或库中无数据不作判定）。
 *
 * 导出供 T-2.5 复用：判断「标题里写明的规格」与「已指认的型号」是否自相矛盾。
 * 🚨 这是拦截「rawText 写 8GB、partId 却是 16GB」的关键——仅比对 variantKey 抓不到它，
 *    因为匹配器对 8GB 标题会**拒答**（返回 null），而不是给出另一个型号。
 */
export function specCrossCheck(f: ExtractedFields, p: Part): string | null {
  const s = p.specs as unknown as Record<string, unknown>;
  const eq = (field: string, want: number | undefined, tol = 0): string | null => {
    if (want === undefined) return null;
    const got = s[field];
    if (typeof got !== "number") return null; // 库里没数据 → 不作判定（不猜）
    return Math.abs(got - want) <= tol ? null : `${field}: 标题 ${want} vs 库 ${got}`;
  };
  if (p.category === "gpu") {
    const c1 = eq("vramGb", f.vramGb);
    if (c1) return c1;
  }
  if (p.category === "storage") {
    const c2 = eq("capacityGb", f.capacityGb, 24); // 1000/1024 表示差异容忍
    if (c2) return c2;
  }
  if (p.category === "psu") {
    const c3 = eq("wattageW", f.wattageW);
    if (c3) return c3;
  }
  if (p.category === "memory") {
    const c4 = eq("speedMts", f.speedMts, 0);
    if (c4) return c4;
    const c5 = eq("kitCount", f.kitCount);
    if (c5) return c5;
    const c6 = eq("perStickGb", f.perStickGb);
    if (c6) return c6;
    if (f.memoryType !== undefined && s.memoryType !== undefined && s.memoryType !== f.memoryType) {
      return `memoryType: 标题 ${f.memoryType} vs 库 ${String(s.memoryType)}`;
    }
  }
  if (
    p.category === "cooler" &&
    f.coolerType !== undefined &&
    s.type !== undefined &&
    s.type !== f.coolerType
  ) {
    return `cooler.type: 标题 ${f.coolerType} vs 库 ${String(s.type)}`;
  }
  if (
    p.category === "motherboard" &&
    f.chipsetNorm !== undefined &&
    typeof s.chipset === "string"
  ) {
    // 库中 chipset 常带厂商前缀（"AMD X870E" / "Intel Z890"）→ 用包含判定而非相等
    const libChipset = keyify(s.chipset);
    if (!libChipset.includes(f.chipsetNorm)) {
      return `chipset: 标题 ${f.chipsetNorm} vs 库 ${s.chipset}`;
    }
  }
  if (
    p.category === "motherboard" &&
    f.mbFormFactor !== undefined &&
    typeof s.formFactor === "string"
  ) {
    const normalize = (value: string): string =>
      value
        .toLowerCase()
        .replace(/[\s_-]+/g, "")
        .replace(/^microatx$/, "matx")
        .replace(/^miniitx$/, "itx")
        .replace(/^extendedatx$/, "eatx");
    const libFormFactor = normalize(s.formFactor);
    const titleFormFactor = normalize(f.mbFormFactor);
    if (libFormFactor !== titleFormFactor) {
      return `formFactor: 标题 ${f.mbFormFactor} vs 库 ${s.formFactor}`;
    }
  }
  return null;
}

function scoreOne(f: ExtractedFields, p: Part, titleNorm: string): Scored {
  const why: string[] = [];
  let score = 0;
  let chipsetMatched = false;
  let cpuModelMatched = false;

  if (f.brandKey !== null && p.brandKey === f.brandKey) {
    score += 40;
    why.push("品牌命中(+40)");
  } else if (f.brandKey !== null) {
    // 标题明确写了别的品牌 → 硬拒绝。
    // 跨品牌误配正是「把 A 的价格挂到 B 上」（T-2.3 要求误配率 ≈ 0）。
    return {
      part: p,
      score: -1,
      why,
      conflict: `品牌不符：标题 ${f.brandKey} vs 库 ${p.brandKey}`,
      evidence: false,
      strong: 0,
      extra: 0,
    };
  }

  const modelKeyNorm = keyify(p.modelKey);
  const modelNorm = keyify(p.model);
  const chipsetNorm = p.specs.kind === "gpu" ? chipsetKey(p) : null;

  if (f.chipsetNorm !== undefined) {
    if (p.category === "gpu") {
      // 精确比对（去厂商填充词后相等）；"RTX 5060" ≠ "RTX 5060 Ti"
      if (chipsetNorm !== null && chipsetNorm === f.chipsetNorm) {
        score += 32;
        chipsetMatched = true;
        why.push("芯片型号精确命中(+32)");
      } else if (
        modelKeyNorm.includes(f.chipsetNorm) &&
        !/ti|super|xtx|xt/.test(
          modelKeyNorm.slice(
            modelKeyNorm.indexOf(f.chipsetNorm) + f.chipsetNorm.length,
            modelKeyNorm.indexOf(f.chipsetNorm) + f.chipsetNorm.length + 4,
          ),
        )
      ) {
        // 库中 chipset 字段缺失时退化为型号键包含判定，但**排除紧随其后的 ti/super/xt 后缀**
        score += 20;
        chipsetMatched = true;
        why.push("芯片型号命中（型号键）(+20)");
      } else {
        return {
          part: p,
          score: -1,
          why,
          conflict: `chipset 不符：标题 ${f.chipsetNorm} vs 库 ${chipsetNorm ?? modelKeyNorm}`,
          evidence: false,
          strong: 0,
          extra: 0,
        };
      }
    } else if (p.category === "motherboard") {
      if (modelNorm.includes(f.chipsetNorm) || modelKeyNorm.includes(f.chipsetNorm)) {
        score += 32;
        chipsetMatched = true;
        why.push("芯片组命中(+32)");
      } else {
        return {
          part: p,
          score: -1,
          why,
          conflict: `chipset 不符：标题 ${f.chipsetNorm}`,
          evidence: false,
          strong: 0,
          extra: 0,
        };
      }
    } else {
      // 标题写了芯片型号，但这是别的品类 → 不拒（如"配 RTX 5070 的电源"），只是无证据
    }
  }

  // CPU 型号只对 CPU 品类生效；且必须**整词**命中
  //（"245k" 不能靠 includes 命中 "245KF" —— 实测踩过，会把 K 版和 KF 版混为一谈）
  if (f.cpuModel !== undefined && p.category === "cpu") {
    const candModelTokens = new Set(tokenize(`${p.model} ${p.modelKey}`));
    if (candModelTokens.has(f.cpuModel)) {
      score += 44;
      cpuModelMatched = true;
      why.push("CPU 型号命中(+44)");
    } else {
      return {
        part: p,
        score: -1,
        why,
        conflict: `CPU 型号不符：标题 ${f.cpuModel}`,
        evidence: false,
        strong: 0,
        extra: 0,
      };
    }
  }

  // 型号关键词 token 重叠（含型号别名与中文系列名）
  const candText = [p.modelKey, p.model, ...p.aliases].join(" ").toLowerCase();
  const candTokens = new Set(tokenize(candText));
  // 🚨 品牌词不算「型号证据」：品牌已单独计分，若品牌词也算证据，
  // 任何同品牌型号都能凭"NVIDIA/ASUS"拿到证据 → 实测把 "RTX A6000" 误配到 "PRO 6000 Blackwell"
  const brandWords = new Set([
    p.brandKey.toLowerCase(),
    ...String(p.brand).toLowerCase().split(/\s+/),
  ]);
  const titleSeries = f.tokens.filter((t) => SERIES_TOKENS.has(t));
  if (titleSeries.length > 0) {
    const candidateSeries = new Set([...candTokens].filter((t) => SERIES_TOKENS.has(t)));
    if (!titleSeries.some((t) => candidateSeries.has(t))) {
      return {
        part: p,
        score: -1,
        why,
        conflict: `系列不符：标题 ${titleSeries.join("/")}`,
        evidence: false,
        strong: 0,
        extra: 0,
      };
    }
  }
  if (p.category === "motherboard") {
    const modelConflict = motherboardModelConflict(f, candTokens);
    if (modelConflict !== null) {
      return {
        part: p,
        score: -1,
        why,
        conflict: modelConflict,
        evidence: false,
        strong: 0,
        extra: 0,
      };
    }
  }
  let overlap = 0;
  let evidenceOverlap = 0;
  let digitEvidence = false;
  /**
   * 「候选多余内容词」惩罚（2026-10-18）。
   *
   * 为什么（3 条真实样本）：打分只看**重叠多少**，于是名字更长的兄弟 SKU 天然占优：
   *   `GeForce RTX 5060 WINDFORCE 8G` → 库里还有 WINDFORCE **MAX** / **MAX OC** / **OC**
   *   `X870 AORUS ELITE WIFI7`        → 库里还有 …WIFI7 **ICE**
   * 标题没说 MAX/OC/ICE，但这些候选因为"词更多"拿到同样甚至更高的分 → 最后平局 → 拒答。
   * 这里对「候选型号键里有、标题里没有」的**内容词**扣分（品牌词/厂商填充词/纯填充词/
   * 已按规格比对过的容量功率等不算）。
   */
  const titleTokenSet = new Set(f.tokens);
  const specStated = {
    capacity: f.capacityGb !== undefined || f.vramGb !== undefined,
    power: f.wattageW !== undefined,
    speed: f.speedMts !== undefined,
    radiator: f.radiatorMm !== undefined,
  };
  const extraContent = [...new Set(tokenize(p.modelKey))].filter(
    (t) =>
      !titleTokenSet.has(t) &&
      !brandWords.has(t) &&
      !VENDOR_FILLER_TOKENS.has(t) &&
      !FILLER_TOKENS.has(t) &&
      !(specStated.capacity && /^\d+(gb|tb|g)$/.test(t)) &&
      !(specStated.power && /^\d+w$/.test(t)) &&
      !(specStated.radiator && /^\d+mm$/.test(t)) &&
      !(specStated.speed && /^\d{3,5}$/.test(t)),
  );
  const extra = extraContent.length;
  if (extra > 0) why.push(`候选多余词 ${extraContent.join("/")}`);

  for (const tok of f.tokens) {
    if (candTokens.has(tok)) {
      overlap += 1;
      // 「型号证据」：非通用词、非品牌词、非规格型数字（6000/32gb/850w 不算；990/9800x3d 那类型号词才算）
      if (
        !brandWords.has(tok) &&
        !GENERIC_TOKENS.has(tok) &&
        !NOISE_TOKENS.has(tok) &&
        !SPEC_TOKEN_RE.test(tok)
      ) {
        evidenceOverlap += 1;
        if (/\d/.test(tok)) digitEvidence = true;
      }
    }
  }
  // 🚨 型号证据必须含**带数字的**型号词（见下方 strong 计算）：否则"AMD Ryzen 5"这类
  // 家族级条目会凭 "ryzen" 一词命中（实测把 Ryzen 5 5600 匹配到家族条目 amd-ryzen-5）
  if (overlap > 0) {
    score += Math.min(18, overlap * 6);
    why.push(`关键词重叠 ${overlap} 个(+${Math.min(18, overlap * 6)})`);
  }

  // 规格交叉校验（硬拒绝优先）
  const conflict = specCrossCheck(f, p);
  if (conflict !== null)
    return { part: p, score: -1, why, conflict, evidence: false, strong: 0, extra: 0 };

  // 规格一致加分
  if (
    f.vramGb !== undefined &&
    (p.specs as unknown as Record<string, unknown>).vramGb === f.vramGb
  ) {
    score += 14;
    why.push("显存一致(+14)");
  }
  if (f.capacityGb !== undefined && p.category === "storage") {
    const cap = (p.specs as unknown as Record<string, unknown>).capacityGb;
    if (typeof cap === "number" && Math.abs(cap - f.capacityGb) <= 24) {
      score += 14;
      why.push("容量一致(+14)");
    }
  }
  if (
    f.wattageW !== undefined &&
    (p.specs as unknown as Record<string, unknown>).wattageW === f.wattageW
  ) {
    score += 14;
    why.push("功率一致(+14)");
  }
  // 内存的规格一致（频率/套装条数/单条容量）—— 这些正是 SKU 的区分维度
  if (p.category === "memory") {
    const s2 = p.specs as unknown as Record<string, unknown>;
    if (f.speedMts !== undefined && s2.speedMts === f.speedMts) {
      score += 14;
      why.push("频率一致(+14)");
    }
    if (f.kitCount !== undefined && s2.kitCount === f.kitCount) {
      score += 10;
      why.push("套装条数一致(+10)");
    }
    if (f.perStickGb !== undefined && s2.perStickGb === f.perStickGb) {
      score += 10;
      why.push("单条容量一致(+10)");
    }
  }

  // 标题片段与型号名的整体重合（如 "魔刃" / "tiplus7100"）。
  // 🚨 要求型号键**足够具体**：否则 "amd-ryzen-5" 这类家族级垃圾条目会因
  // 「是标题的前缀」而命中（实测把 Ryzen 5 5600 匹配到家族条目）
  const compactTitle = keyify(titleNorm);
  let modelKeyHit = false;
  const keyIsSpecific =
    /\d{3,}/.test(modelKeyNorm) ||
    tokenize(p.modelKey).filter((t) => !brandWords.has(t)).length >= 2;
  if (modelKeyNorm.length >= 4 && keyIsSpecific && compactTitle.includes(modelKeyNorm)) {
    score += 20;
    modelKeyHit = true;
    why.push("型号键整体命中(+20)");
  }

  // 型号证据：芯片/CPU 型号命中、型号键整体命中、或**含数字的**型号词重叠
  const strong =
    (chipsetMatched ? 1 : 0) +
    (cpuModelMatched ? 1 : 0) +
    (modelKeyHit ? 1 : 0) +
    (evidenceOverlap > 0 && digitEvidence ? 1 : 0);

  return { part: p, score, why, conflict: null, evidence: strong > 0, strong, extra };
}

/** 候选相对对照候选的「区分性 token」：只在 A 出现、不在 B 出现的型号词（排除噪声词）。
 *  用于歧义判定：标题里若出现了 A 的区分词、B 的没有 → A 胜出；两者都没有 → 标题不足以区分。 */
function distinguishingTokens(a: Part, b: Part): string[] {
  const ta = tokenize([a.modelKey, a.model, ...a.aliases].join(" ").toLowerCase());
  const tb = new Set(tokenize([b.modelKey, b.model, ...b.aliases].join(" ").toLowerCase()));
  // 只用「纯填充词」表过滤（**保留 oc/pro/gaming/颜色/后缀**：它们正是 SKU 区分维度）
  // 🚨 芯片型号里的纯数字（5070）与厂商填充词（ti/super）对所有同芯片候选都一样，
  // 不能算「系列区分词」——否则 PRIME 与 TUF 会同时靠 "5070/ti" 拿到支持度而平局。
  return ta.filter(
    (t) =>
      !tb.has(t) &&
      !FILLER_TOKENS.has(t) &&
      !VENDOR_FILLER_TOKENS.has(t) &&
      // ASUS 压缩后缀 "-O16G"（OC + 16G）会同时出现在多个系列的别名里，
      // 不能当「系列区分词」，否则 PRIME 与 TUF 会靠它平局。
      !/^o\d{1,2}g$/.test(t) &&
      !/^\d+$/.test(t),
  );
}

/** 各品类里「构成 variantKey 区分度」的规格字段（契约 §2.2 的 discriminator 来源） */
const DISCRIMINATOR_FIELDS: Partial<Record<Category, string[]>> = {
  memory: ["memoryType", "speedMts", "totalCapacityGb", "kitCount", "perStickGb"],
  gpu: ["vramGb", "chipset"],
  storage: ["capacityGb", "interface"],
  psu: ["wattageW"],
  cooler: ["type", "radiatorSizeMm"],
  cpu: ["socket", "cores"],
  motherboard: ["socket", "chipset"],
  case: [],
};

/**
 * 两个候选在某区分字段上取值不同、且**标题未给出该字段** → 返回该字段名（歧义）。
 * 标题给了该字段（如 kit 写 2×16GB）则不算歧义 —— 打分层的规格交叉校验已保证只有符合项能留下。
 */
function unstatedDiscriminatorDiff(f: ExtractedFields, a: Part, b: Part): string | null {
  const fields = DISCRIMINATOR_FIELDS[a.category] ?? [];
  const sa = a.specs as unknown as Record<string, unknown>;
  const sb = b.specs as unknown as Record<string, unknown>;
  const stated: Record<string, unknown> = {
    vramGb: f.vramGb,
    capacityGb: f.capacityGb,
    wattageW: f.wattageW,
    speedMts: f.speedMts,
    kitCount: f.kitCount,
    perStickGb: f.perStickGb,
    memoryType: f.memoryType,
    type: f.coolerType,
    radiatorSizeMm: f.radiatorMm,
  };
  for (const field of fields) {
    if (
      sa[field] !== sb[field] &&
      sa[field] !== null &&
      sb[field] !== null &&
      stated[field] === undefined
    ) {
      return field;
    }
  }
  return null;
}

// ------------------------------------------------------------- 主入口

const BRAND_CACHE = new WeakMap<Catalog, Map<string, string>>();

/** 品牌字典：别名（brandKey + 库内品牌名 + 中文别名表，均小写） → brandKey */
function brandDict(c: Catalog): Map<string, string> {
  let map = BRAND_CACHE.get(c);
  if (!map) {
    map = new Map();
    // 先放中文别名表（值即 brandKey；仅当该 brandKey 确实在库中时才登记，避免死映射）
    const inCatalog = new Set(c.parts.map((p) => p.brandKey));
    for (const [alias, key] of Object.entries(BRAND_ALIASES)) {
      if (inCatalog.has(key)) map.set(alias.toLowerCase(), key);
    }
    // 再用库内实际品牌名/brandKey 覆盖补充（库数据优先，纯 ASCII 时也是这里的来源）
    for (const p of c.parts) {
      if (typeof p.brandKey === "string" && p.brandKey.length > 0) {
        map.set(p.brandKey.toLowerCase(), p.brandKey);
        if (typeof p.brand === "string" && p.brand.trim() !== "")
          map.set(p.brand.toLowerCase(), p.brandKey);
      }
    }
    BRAND_CACHE.set(c, map);
  }
  return map;
}

/**
 * 标题 → 型号（契约 §9 冻结签名 + 可选第三参数 options）。
 * 低于阈值 → `partId: null`（保留 rawText 由调用方处理），并给出候选供人工确认。
 */
export function matchByTitle(c: Catalog, title: string, options?: MatchOptions): TitleMatch {
  const th = { ...DEFAULT_THRESHOLDS, ...options?.thresholds };
  const extracted = extractFields(title, brandDict(c), options?.category ?? null);
  // ② LLM 抽取钩子：只合并字段，判定仍走 ③（确定性）
  const llm = options?.llmExtract?.(title) ?? null;
  const f: ExtractedFields = llm ? { ...extracted, ...llm, tokens: extracted.tokens } : extracted;
  if (f.category !== null && extracted.category === null && llm?.category)
    f.category = llm.category;

  const norm = normalizeTitle(title);
  /**
   * 候选池按「先窄后宽」逐级尝试，取**第一个有候选过线**的池：
   *   ① 调用方给的类目提示（配置单项自带，最可靠）
   *   ② 标题抽取出的类目（依赖中文类别词，商品标题常常没有）
   *   ③ 全库（兜底：宁可慢不可错）
   * 这样既能在正常情况下把池缩到 1/8（更快、也更少跨品类误配），
   * 又不会因提示给错或给了一个库中不存在的类目（monitor / keyboard_mouse）而丢召回。
   */
  const pools: Part[][] = [];
  for (const cat of [options?.category ?? null, f.category]) {
    if (cat === null) continue;
    const sub = c.parts.filter((p) => p.category === cat);
    if (sub.length > 0) pools.push(sub);
  }
  pools.push(c.parts);

  let scored: Scored[] = [];
  for (const pool of pools) {
    scored = [];
    for (const p of pool) {
      const s = scoreOne(f, p, norm);
      if (s.score > 0) scored.push(s);
    }
    if (scored.length > 0) break;
  }
  scored.sort((a, b) => b.score - a.score || (a.part.id < b.part.id ? -1 : 1));

  const titleSet = new Set(f.tokens);
  const titleCompact = keyify(norm);
  const titleSupports = (t: string): boolean => titleSet.has(t) || titleCompact.includes(t);

  // —— 重排：在同一分数簇内，优先「标题支持的区分词更多」的候选 ——
  // 例：标题写 White 时白色版胜出；标题写 ZERO DARK 时该版胜出；
  // 若簇内没有任何候选有标题支持的区分词 → 标题不足以区分（歧义）
  const CLUSTER = 8;
  const cluster = scored.filter((s) => s.score >= (scored[0]?.score ?? 0) - CLUSTER);
  let top = scored[0];
  let ambiguous = false;
  if (cluster.length > 1) {
    // 支持度 = **能靠标题词排除掉多少个对手**（有界，语义即"标题对它的区分力"）。
    // 🚨 早期写成"两两求差再累加 token"会重复计数（实测 support=260 的荒谬值），
    // 写成"自身被标题确认的 token 数"又会偏袒名字冗长的条目（实测选错白色版）。
    const support = new Map<string, number>();
    for (const a of cluster) {
      let ruled = 0;
      for (const b of cluster) {
        if (b.part.variantKey === a.part.variantKey) continue;
        if (distinguishingTokens(a.part, b.part).some(titleSupports)) ruled += 1;
      }
      support.set(a.part.id, ruled);
    }
    const byRank = [...cluster].sort(
      (a, b) => (support.get(b.part.id) ?? 0) - (support.get(a.part.id) ?? 0) || b.score - a.score,
    );
    const topSupport = support.get(byRank[0].part.id) ?? 0;
    const topScore = byRank[0].score;
    /** 支持度与分数都并列的候选 —— 常规情况下它们就是「真歧义」 */
    const finalists = byRank.filter(
      (c) => (support.get(c.part.id) ?? 0) === topSupport && c.score === topScore,
    );

    /**
     * 平局裁决：**只承认「型号键的 token 全部被标题覆盖」（extra === 0）的候选。**
     *
     * 这一条同时解释了三类实测（都验证过）：
     *   · X870 AORUS ELITE WIFI7：库里同时有基版与 WIFI7 ICE。基版 extra=0，ICE 多一个标题
     *     没写的 ice → 选基版。
     *   · FOCUS GX-750 750W 金牌：库里只有 ATX3-FOCUS-GX-750-WHITE，它多出 atx3/white
     *     → 没有任何 extra=0 的候选 → **拒答**（此前会退而求其次挑分数最高的，等于替用户认了 White 版）。
     *   · WINDFORCE 8G：库里还有 MAX / MAX OC / OC，它们都多出标题没写的词 → 只有基版 extra=0。
     */
    const exact = finalists.filter((c) => c.extra === 0);
    const best = exact.length === 1 ? exact[0] : byRank[0];
    top = best;
    // 真歧义：并列候选里没有「被标题完全覆盖」的那一条（0 条或多条）→ 不替用户选
    const tied = finalists.length > 1 && exact.length !== 1;
    if (topSupport === 0 || tied) ambiguous = true;
  }

  // 🚨 品牌证据：除 CPU 外（型号号本身全厂商唯一），标题没给品牌时不得指认具体 SKU ——
  // 同一芯片/规格下有多个品牌在售，"猜一个品牌"就是误配
  if (f.brandKey === null && top !== undefined && top.part.category !== "cpu") ambiguous = true;

  /**
   * 「系列词落空 + 候选没有系列级证据」→ 不替用户选（2026-10-19）。
   *
   * 反例（实测）：`影驰GeForce RTX 5060 Ti 魔刃MAX OC`。
   * 候选 `geforce-rtx-5060-ti-galax` 拿到的分全部来自**品牌 + 芯片 + 规格**，
   * 标题里的「魔刃」在库里一条都对不上；同族还有 8G/16G 两个 SKU，标题又没写容量。
   * 此时给出 partId 就是替用户认了一个系列 —— 必须拒答。
   *
   * 🚨 但**不能**简化成「系列词落空就拒答」：反例是
   * `十铨科技XTREEM幻镜 DDR5 8200 48GB（2×24GB）`——「幻镜」确实不在库里，
   * 但标题里的 `XTREEM` 命中了候选型号键，属于**有系列级证据**，应当照常命中。
   * 所以判据是两条同时成立：
   *   ① 候选**没有任何**来自标题的内容词（品牌/厂商词/噪声/规格词都不算）；
   *   ② 标题里有一个中文词，同族候选**谁都不认得**（排除品牌名与类别/颜色词）。
   */
  if (!ambiguous && top !== undefined) {
    const topChipset = chipsetKey(top.part);
    const topBrandWords = new Set([
      top.part.brandKey.toLowerCase(),
      ...String(top.part.brand).toLowerCase().split(/\s+/),
    ]);
    const topKeyTokens = new Set(tokenize(top.part.modelKey));
    const evidenceTokens = f.tokens.filter(
      (t) =>
        !topBrandWords.has(t) &&
        !VENDOR_FILLER_TOKENS.has(t) &&
        !NOISE_TOKENS.has(t) &&
        !SPEC_TOKEN_RE.test(t) &&
        // 🚨 芯片自身的 token（含粘连写法 `rtx5060ti`）不算"系列证据"——
        // 它只证明"同一颗芯片"，而这里要问的是"有没有落到某个**系列**上"。
        // 实测踩坑：`rtx5060ti` 这个粘连 token 让 `魔刃MAX` 被误判成"有系列证据"。
        !(topChipset !== null && (t.includes(topChipset) || topChipset.includes(t))) &&
        topKeyTokens.has(t),
    );
    const hasSeriesEvidence = evidenceTokens.length > 0;
    if (!hasSeriesEvidence) {
      const family = scored.filter((s) => {
        if (s.part.brandKey !== top.part.brandKey || s.part.category !== top.part.category) {
          return false;
        }
        // 非 GPU/主板：没有芯片组概念，同品牌同品类即视为同族
        if (topChipset === null) return true;
        const ck = chipsetKey(s.part);
        // 🚨 芯片键可能缺失、也可能是更长的写法（如 `rtx5060ti16gb`）。
        // 只做精确相等会漏掉兄弟条目 —— 实测 `galax 5060 Ti` 的 16G 那条因此被排除，
        // 导致「同族 = 1 条」、拒答规则不触发（`魔刃MAX` 就是这样漏网的）。
        if (
          ck !== null &&
          (ck === topChipset || ck.includes(topChipset) || topChipset.includes(ck))
        ) {
          return true;
        }
        return keyify(s.part.modelKey).includes(topChipset);
      });
      // 同族只有 **1 条** 时不触发：那不是"选哪个 SKU"的问题（库里就这一条），
      // 拒答它会把 ZOL 真实配置单里的显卡也打掉（实测 parse 6 → 5），
      // 而那个样本的系列归属本身尚未确证（见 fixtures/aliases/README.md §6.3）。
      if (family.length >= 2) {
        const familyText = family
          .map((s) => [s.part.modelKey, s.part.model, ...s.part.aliases].join(" ").toLowerCase())
          .join(" ");
        // 🚨 必须排除**品牌中文名**（华硕/技嘉/影驰…）：它们也是中文 token，
        // 但显然不是"系列词落空"。用品牌字典判断（`dict.get(tok) === 该品牌` 即品牌词）。
        const dict = brandDict(c);
        const unplacedCjk = f.tokens.some(
          (t) =>
            /[\u4e00-\u9fff]/.test(t) &&
            !isAttributeOnlyCjk(t) &&
            dict.get(t) !== top.part.brandKey &&
            !familyText.includes(t),
        );
        if (unplacedCjk) ambiguous = true;
      }
    }
  }

  // ⚠️ 2026-10-14 原型记录（**未采纳，勿直接照抄**）：「系列词落空 + 同族多 SKU → 不替用户选」。
  // 判据：标题里有一个中文系列词（既非品牌名、也非类别词），候选自身找不到它，
  //      且同族候选 ≥2 条 → 判歧义。
  // 效果：实测修好 `万丽雪狐…RTX 5070` 与 `影驰…RTX 5060 Ti 魔刃MAX OC` 两条误配
  //      （误配率 2/62 → 1/62）。
  // 🚨 **但不能单独上线**：它会把「中文系列名合法、只是库里还没登记别名」的样本一起拒答
  //    （实测 `十铨科技XTREEM幻镜 DDR5 8200` 被误伤），ZOL 配置单可解析项 6 → 5，
  //    跌破 T-2.5 验收线（≥6）。
  // → **必须与「中文系列别名表」同时上**（T-2.3 待办 ①），否则是净负。

  // 🚨 规格级歧义：同簇候选之间在某个**标题没写**的区分字段上取值不同，
  // 且标题的区分词**也没能**把两者分开
  //（如内存套装条数：标题只写 32GB，库里有 1×32 与 2×16 两种 SKU → 不能替用户选一个）
  //
  // ⚠️ 2026-10-14 试过把比对集合从 `cluster` 放宽到「同品牌同芯片的全部兄弟 SKU」，
  // 想修「同族有两个 SKU、标题没写区分字段」这类漏判（实测 2 例）。**结果不成立，已撤回**：
  // 应命中样本被打掉 3 条（MSI X870E CARBON WIFI / ASUS TUF B650M-PLUS / 九州风神 AK620
  // ZERO DARK），而目标 2 例并未修好。留此记录避免重走。
  if (!ambiguous && top !== undefined && cluster.length > 1) {
    for (const other of cluster) {
      if (other.part.variantKey === top.part.variantKey) continue;
      const tokenSupport = distinguishingTokens(top.part, other.part).some(titleSupports);
      const otherSupport = distinguishingTokens(other.part, top.part).some(titleSupports);
      if (tokenSupport || otherSupport) continue; // 标题的型号词已能区分这一对 → 不算歧义
      if (unstatedDiscriminatorDiff(f, top.part, other.part) !== null) {
        ambiguous = true;
        break;
      }
    }
  }

  const candidates: MatchCandidate[] = scored.slice(0, 3).map((s) => ({
    partId: s.part.id,
    variantKey: s.part.variantKey,
    displayName: `${s.part.brand} ${s.part.model}`,
    score: Math.max(0, Math.min(1, s.score / 120)),
    reason: s.why.join("；"),
  }));

  const extractedOut: Record<string, unknown> = { ...f };
  if (!top) {
    return {
      partId: null,
      variantKey: null,
      confidence: "none",
      candidates,
      extracted: extractedOut,
    };
  }

  const strong = top.strong;
  const second = scored.find((s) => s.part.variantKey !== top.part.variantKey);
  const unique = second === undefined;

  let confidence: MatchConfidence;
  if (!top.evidence) {
    // 只有品牌命中、没有任何型号级证据 → 不给 partId（那等于猜一个同品牌型号）
    confidence = "none";
  } else if (ambiguous) {
    confidence = "low"; // 有候选但不足以指认，交给用户确认
  } else if (strong >= 2 && top.score >= th.exact && unique) confidence = "exact";
  else if (strong >= 1 && top.score >= th.high && unique) confidence = "high";
  else if (top.score >= th.low) confidence = "low";
  else confidence = "none";

  if (confidence === "none" || ambiguous) {
    return { partId: null, variantKey: null, confidence, candidates, extracted: extractedOut };
  }
  return {
    partId: top.part.id,
    variantKey: top.part.variantKey,
    confidence,
    candidates,
    extracted: extractedOut,
  };
}
