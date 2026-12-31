/**
 * 运行时规格观测的**校验**（契约 v1.8 / `docs/PROJECT.md` §5.4）。
 *
 * 这是"让 agent 上网查"的**安全闸**：观测要进入判定链，必须先过这里。
 * 五类检查：
 *  ① 指向合法配置项 & 字段属于该品类白名单；
 *  ② 权威等级合法；
 *  ③ `sourceUrl` 是 http(s) 且**不是搜索页**；
 *  ④ `sourceQuote` 非空（逐字引用，防止"模型觉得应该是"）；
 *  ⑤ 数值范围合理（长度 30mm / 3000mm 这类明显错误直接拒收）+ 类型匹配。
 *
 * 🚨 被拒的观测**不得静默丢弃**：`rejected` 会带原因返回，由调用方（插件工具）如实呈现。
 */

import type { Build, Category, SpecAuthority, SpecObservationInput } from "../model/index.ts";
import {
  compactQuoteText,
  modelTokens,
  normalizeQuoteText,
} from "./text-match.ts";

export { normalizeQuoteText } from "./text-match.ts";

const AUTHORITIES: readonly SpecAuthority[] = [
  "S1-official",
  "S2-curated",
  "S3-aggregator",
  "unknown",
];

/**
 * 各品类允许被外部观测覆盖的字段（与 `specs` 的字段名一致）。
 *
 * 同时作为 `BuildItem.declared` 的键白名单（见 `extract/validate-build.ts`），
 * 保证「用户声明」与「运行时观测」能表达同一组字段。
 */
export const ALLOWED_FIELDS: Partial<Record<Category, readonly string[]>> = {
  cpu: [
    "socket",
    "cores",
    "threads",
    "baseClockGhz",
    "boostClockGhz",
    "tdpW",
    "pl2W",
    "hasIgpu",
    "memoryTypes",
    "maxMemoryMts",
    "pcieVersion",
    "pcieLanes",
    "generation",
  ],
  motherboard: [
    "socket",
    "chipset",
    "formFactor",
    "memoryType",
    "memorySlots",
    "maxMemoryMts",
    "vrmPhases",
    "m2Slots",
    "sataPorts",
    "hasFrontUsbC",
    "biosMinCpuGeneration",
  ],
  gpu: [
    "chipset",
    "vramGb",
    "vramType",
    "lengthMm",
    "thicknessSlots",
    "powerConnectors",
    "tdpW",
    "peakPowerW",
    "pcieVersion",
    "pcieLanes",
  ],
  memory: [
    "memoryType",
    "totalCapacityGb",
    "kitCount",
    "perStickGb",
    "speedMts",
    "casLatency",
    "rank",
    "voltage",
  ],
  storage: [
    "capacityGb",
    "interface",
    "pcieVersion",
    "nand",
    "hasDram",
    "tbw",
    "readMbps",
    "formFactor",
  ],
  psu: ["wattageW", "efficiency", "modular", "connectors", "atxVersion", "lengthMm"],
  cooler: ["type", "tdpRatingW", "heightMm", "radiatorSizeMm", "supportedSockets", "noiseDb"],
  case: [
    "supportedFormFactors",
    "maxGpuLengthMm",
    "maxCoolerHeightMm",
    "radiatorSupport",
    "fanSlots",
    "includedFans",
    "frontUsbC",
  ],
};

/** 数值字段的合理范围（min, max）。超出即拒收——防止把 30mm / 3000W 这类错误写进判定。 */
export const NUMERIC_RANGES: Record<string, readonly [number, number]> = {
  cores: [1, 256],
  threads: [1, 512],
  tdpW: [1, 1500],
  pl2W: [1, 1500],
  wattageW: [100, 3000],
  tdpRatingW: [10, 1500],
  peakPowerW: [10, 2000],
  vramGb: [1, 128],
  capacityGb: [1, 100000],
  totalCapacityGb: [1, 1024],
  perStickGb: [1, 256],
  speedMts: [1000, 12000],
  kitCount: [1, 12],
  lengthMm: [50, 600],
  heightMm: [20, 400],
  maxGpuLengthMm: [50, 600],
  maxCoolerHeightMm: [20, 400],
  radiatorSizeMm: [120, 480],
  radiatorSupport: [120, 480],
  thicknessSlots: [1, 5],
  m2Slots: [0, 12],
  sataPorts: [0, 16],
  memorySlots: [1, 12],
  noiseDb: [5, 80],
  baseClockGhz: [0.5, 7],
  boostClockGhz: [0.5, 8],
  pcieVersion: [1, 6],
  pcieLanes: [0, 128],
  maxMemoryMts: [1000, 12000],
  casLatency: [1, 100],
  voltage: [0.5, 3],
  tbw: [1, 100000],
  readMbps: [1, 20000],
  fanSlots: [0, 20],
  includedFans: [0, 20],
};

/** 值必须是 string[] 的字段 */
export const SPEC_STRING_ARRAY_FIELDS = new Set([
  "memoryTypes",
  "powerConnectors",
  "connectors",
  "supportedSockets",
  "supportedFormFactors",
]);

/** 值必须是 number[] 的字段（机箱冷排支持尺寸） */
export const SPEC_NUMBER_ARRAY_FIELDS = new Set(["radiatorSupport"]);

/** 搜索页不能作为来源（无法复核具体结论） */
const SEARCH_HOSTS = ["bing.com", "baidu.com", "sogou.com", "so.com", "sm.cn"];

function isSearchHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "search.jd.com" ||
    SEARCH_HOSTS.some((base) => host === base || host.endsWith(`.${base}`)) ||
    /(^|\.)google\.[a-z.]+$/.test(host)
  );
}

export function observationUrlIssue(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "sourceUrl 必须是合法 http(s) URL";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "sourceUrl 必须是 http(s)";
  }
  if (isSearchHost(parsed.hostname)) {
    return "sourceUrl 不能是搜索结果页（请填具体内容页，如品牌官网规格页）";
  }
  return null;
}

export interface RejectedObservation {
  observation: SpecObservationInput;
  reason: string;
}

export interface SpecObservationValidation {
  accepted: SpecObservationInput[];
  rejected: RejectedObservation[];
}

function reject(list: RejectedObservation[], o: SpecObservationInput, reason: string): void {
  list.push({ observation: o, reason });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenSequenceAppears(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    if (needle.every((token, index) => haystack[start + index] === token)) return true;
  }
  return false;
}

function textAppears(quote: string, value: string): boolean {
  const haystack = normalizeQuoteText(quote);
  const variants: Record<string, string[]> = {
    air: ["air", "风冷"],
    aio: ["aio", "水冷"],
    full: ["full", "全模组"],
    semi: ["semi", "半模组"],
    none: ["none", "非模组", "直出"],
    matx: ["matx", "m-atx", "micro-atx", "microatx"],
    itx: ["itx", "mini-itx"],
    atx: ["atx"],
    eatx: ["eatx", "e-atx", "extended atx"],
    nvme: ["nvme", "pcie", "pci-e", "pci express", "m.2 nvme"],
    sata: ["sata"],
    "80plus gold": ["80plus gold", "80 plus gold", "gold", "金牌"],
    "80plus white": ["80plus white", "80 plus white", "white", "白牌"],
    "80plus bronze": ["80plus bronze", "80 plus bronze", "bronze", "铜牌"],
    "80plus silver": ["80plus silver", "80 plus silver", "silver", "银牌"],
    "80plus platinum": ["80plus platinum", "80 plus platinum", "platinum", "铂金"],
    "80plus titanium": ["80plus titanium", "80 plus titanium", "titanium", "钛金"],
  };
  const normalizedValue = normalizeQuoteText(value);
  const needleVariants = variants[normalizedValue] ?? [value];
  for (const variant of needleVariants) {
    const needle = compactQuoteText(variant);
    if (needle === "") continue;
    if (/[a-z0-9]/i.test(needle)) {
      // ATX 是 M-ATX/MATX 的真子串；板型判定必须把二者视为不同值。
      if (needle === "atx") {
        if (/(?:^|[^a-z0-9-])atx(?![a-z0-9-])/i.test(haystack)) return true;
        continue;
      }
      // ASCII 值按 token 序列匹配：`8pin` 不能命中 `18pin`，`3.0` 不能命中 `13.0`；
      // 同时允许 `8 pin` / `8-pin` 这类排版差异。
      if (tokenSequenceAppears(modelTokens(haystack), modelTokens(variant))) return true;
      continue;
    }
    if (compactQuoteText(haystack).includes(needle)) return true;
  }
  return false;
}

function numberAppears(quote: string, value: number): boolean {
  const text = normalizeQuoteText(quote);
  const literal = Number.isInteger(value) ? String(value) : String(value);
  const pattern = new RegExp(`(?<![0-9.])${escapeRegExp(literal)}(?![0-9.])`);
  return pattern.test(text);
}

function capacityAppears(quote: string, value: number): boolean {
  if (numberAppears(quote, value)) return true;
  const text = normalizeQuoteText(quote);
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(tb|t)\b/g)) {
    if (Number.parseFloat(match[1]) * 1000 === value) return true;
  }
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(gb|g)\b/g)) {
    if (Number.parseFloat(match[1]) === value) return true;
  }
  return false;
}

function pcieVersionAppears(quote: string, value: number): boolean {
  const text = normalizeQuoteText(quote);
  const major = Math.trunc(value);
  if (major !== value) return numberAppears(text, value);
  return (
    numberAppears(text, major) ||
    new RegExp(`(?<![0-9.])${major}\\.0(?![0-9.])`).test(text)
  );
}

const NUMBER_CONTEXTS: Record<string, Array<{ value: number; pattern: RegExp }>> = {
  memorySlots: [
    { value: 2, pattern: /双\s*(?:插槽|内存槽|dimm)/i },
    { value: 4, pattern: /四\s*(?:插槽|内存槽|dimm)/i },
  ],
  kitCount: [
    { value: 2, pattern: /双条|两条|2\s*条/i },
    { value: 4, pattern: /四条|4\s*条/i },
  ],
};

function contextualNumberAppears(field: string, quote: string, value: number): boolean {
  if (numberAppears(quote, value)) return true;
  const contexts = NUMBER_CONTEXTS[field];
  return contexts?.some((context) => context.value === value && context.pattern.test(quote)) ?? false;
}

const BOOLEAN_FIELD_CONTEXT: Record<string, RegExp> = {
  hasIgpu: /(?:核显|集显|集成显卡|igpu|integrated\s+graphics)/i,
  hasFrontUsbC: /(?:usb[-\s]?c|type[-\s]?c)/i,
  hasDram: /(?:dram|独立缓存|缓存)/i,
};

const CONNECTOR_RE =
  /(?<![0-9a-z])(eps\s*-?\s*)?(12vhpwr|12v-?2x-?6|(?:20\s*\+\s*4|24)\s*-?\s*pin|(?:6\s*\+\s*2|8|6)\s*-?\s*pin(?:\s*(pcie|eps|cpu))?|4\s*\+\s*4\s*-?\s*pin|sata|molex|fdd)(?:\s*[x×*]\s*(\d+))?/gi;

function connectorToken(prefix: string, raw: string, suffix: string): string {
  const token = normalizeQuoteText(raw).replace(/\s+/g, "");
  const family = normalizeQuoteText(suffix || prefix).replace(/\s+/g, "");
  if (token === "12vhpwr" || /^12v-?2x-?6$/.test(token)) return "12vhpwr";
  if (/^(?:20\+4|24)pin$/.test(token)) return "24pin";
  if (/^(?:6\+2|8)pin$/.test(token)) {
    return family === "eps" || family === "cpu" || family === "eps-" ? "eps8pin" : "8pin";
  }
  if (token === "4+4pin") return "eps8pin";
  if (token === "6pin") return family === "eps" || family === "cpu" ? "eps6pin" : "6pin";
  return token;
}

function connectorCounts(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const raw of values) {
    for (const match of raw.matchAll(CONNECTOR_RE)) {
      const token = connectorToken(match[1] ?? "", match[2], match[3] ?? "");
      const count = match[4] === undefined ? 1 : Number.parseInt(match[4], 10);
      if (!Number.isInteger(count) || count <= 0) continue;
      counts.set(token, (counts.get(token) ?? 0) + count);
    }
  }
  return counts;
}

function connectorsAppear(quote: string, values: readonly string[]): boolean {
  const required = connectorCounts(values);
  if (required.size === 0) return values.every((entry) => textAppears(quote, entry));
  const available = connectorCounts([quote]);
  for (const [token, count] of required) {
    if ((available.get(token) ?? 0) < count) return false;
  }
  return true;
}

function booleanAppears(quote: string, value: boolean, field: string): boolean {
  const text = normalizeQuoteText(quote);
  const context = BOOLEAN_FIELD_CONTEXT[field];
  if (context && !context.test(text)) return false;
  if (value) {
    // “不支持”“没有”“不是”不能当成肯定证据。
    return (
      /(?<!不)支持/.test(text) ||
      /(?<!没)有/.test(text) ||
      /\btrue\b|\byes\b/.test(text) ||
      /[✓√]/.test(text) ||
      /(?<![不否])是/.test(text)
    );
  }
  return /不支持|\bno\b|\bfalse\b|[×✗]|否|(?:^|[^有])无/.test(text);
}

function parseNumeric(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const match = /-?\d+(?:\.\d+)?/.exec(raw.normalize("NFKC"));
  if (match === null) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : null;
}

function canonicalFormFactor(raw: string): string {
  const compact = compactQuoteText(raw);
  if (compact.includes("m2") || compact.includes("2280") || /2\.5|3\.5/.test(raw)) {
    return raw.trim();
  }
  if (/microatx|m-atx|matx/i.test(raw) || compact === "matx") return "MATX";
  if (/extendedatx|e-atx|eatx/i.test(raw) || compact === "eatx") return "EATX";
  if (compact === "itx" || compact.includes("miniitx")) return "ITX";
  if (compact === "atx") return "ATX";
  return raw.trim();
}

function canonicalEfficiency(raw: string): string {
  const compact = compactQuoteText(raw);
  if (compact.includes("titanium") || compact.includes("钛金")) return "80Plus Titanium";
  if (compact.includes("platinum") || compact.includes("铂金")) return "80Plus Platinum";
  if (compact.includes("gold") || compact.includes("金牌")) return "80Plus Gold";
  if (compact.includes("silver") || compact.includes("银牌")) return "80Plus Silver";
  if (compact.includes("bronze") || compact.includes("铜牌")) return "80Plus Bronze";
  if (compact.includes("white") || compact.includes("白牌")) return "80Plus White";
  return raw.trim();
}

function canonicalChipset(raw: string): string {
  const text = raw.trim();
  const matxLike = /^([abhzx]\d{3,4})m(?:\b|$)/i.exec(text);
  if (matxLike) return matxLike[1].toUpperCase();
  const plain = /^([abhzx]\d{3,4})\b/i.exec(text);
  if (plain) return plain[1].toUpperCase();
  return text;
}

function canonicalString(field: string, raw: unknown): string {
  const text = String(raw).trim();
  if (field === "interface") {
    const compact = compactQuoteText(text);
    if (compact.includes("sata")) return "SATA";
    if (
      compact.includes("nvme") ||
      compact.includes("pcie") ||
      compact.includes("pci-express") ||
      compact.includes("m2")
    ) {
      return "NVMe";
    }
    return text;
  }
  if (field === "efficiency") return canonicalEfficiency(text);
  if (field === "formFactor") return canonicalFormFactor(text);
  if (field === "chipset") return canonicalChipset(text);
  if (field === "memoryType") {
    if (/ddr5/i.test(text)) return "DDR5";
    if (/ddr4/i.test(text)) return "DDR4";
    return text.toUpperCase();
  }
  if (field === "socket") {
    const normalized = text
      .toUpperCase()
      .replace(/^SOCKET[\s-]*/, "")
      .replace(/[\s-]+/g, "");
    return normalized.replace(/^(?:FC|C)?LGA/, "LGA");
  }
  if (field === "vramType" || field === "nand") {
    return text.toUpperCase();
  }
  if (field === "modular") {
    const compact = compactQuoteText(text);
    if (compact.includes("全模组") || compact === "full") return "full";
    if (compact.includes("半模组") || compact === "semi") return "semi";
    if (compact.includes("非模组") || compact.includes("直出") || compact === "none") {
      return "none";
    }
    return text;
  }
  if (field === "type") {
    if (/水冷|aio/i.test(text)) return "aio";
    if (/风冷|air/i.test(text)) return "air";
    return text;
  }
  return text;
}

function canonicalConnectorEntry(raw: string): string {
  const text = normalizeQuoteText(raw);
  if (/^12v-?2x-?6$/i.test(text)) return "12V-2x6";
  if (text === "12vhpwr") return "12VHPWR";
  const match = /^(.*?)(?:\s*[x×*]\s*(\d+))?$/i.exec(text);
  if (match === null) return text.replace(/\s+/g, "");
  const base = match[1].trim().replace(/\s+/g, "");
  if (base === "") return text;
  return match[2] === undefined ? base : `${base} x ${Number.parseInt(match[2], 10)}`;
}

export type SpecFieldValue = string | number | boolean | string[] | number[];

export type SpecValueCanonicalization =
  | { ok: true; value: SpecFieldValue }
  | { ok: false; reason: string };

/**
 * 把模型/页面常见的写法收敛到契约值：
 *  - `4.0` → 4（pcieVersion）、`1TB` → 1000（capacityGb）、`326.66mm` → 326.66；
 *  - `PCI-E` → NVMe、`金牌` → 80Plus Gold、`M-ATX` → MATX；
 *  - `8 pin x 3` 保留为 `8pin x 3`（由接口计数解析器解释数量）。
 */
export function canonicalizeSpecValue(
  field: string,
  raw: unknown,
): SpecValueCanonicalization {
  if (SPEC_STRING_ARRAY_FIELDS.has(field)) {
    const entries: string[] =
      typeof raw === "string"
        ? [raw]
        : Array.isArray(raw) && raw.every((entry) => typeof entry === "string")
          ? (raw as string[])
          : [];
    if (entries.length === 0) {
      return { ok: false, reason: `字段 ${field} 需要 string[]（如 ["8pin", "8pin"]）` };
    }
    const canonical = entries.map((entry) => {
      if (field === "powerConnectors" || field === "connectors") {
        return canonicalConnectorEntry(entry);
      }
      if (field === "supportedFormFactors") return canonicalFormFactor(entry);
      if (field === "supportedSockets") return entry.trim().toUpperCase();
      return entry.trim();
    });
    return { ok: true, value: canonical };
  }
  if (SPEC_NUMBER_ARRAY_FIELDS.has(field)) {
    const entries =
      typeof raw === "number"
        ? [raw]
        : typeof raw === "string"
          ? raw.split(/[,，、/]/).map((entry) => parseNumeric(entry))
          : Array.isArray(raw)
            ? raw.map((entry) => parseNumeric(entry))
            : [];
    if (entries.length === 0 || entries.some((entry) => entry === null)) {
      return { ok: false, reason: `字段 ${field} 需要 number[]（如 [240, 360]）` };
    }
    return { ok: true, value: entries as number[] };
  }
  if (NUMERIC_RANGES[field]) {
    let value = parseNumeric(raw);
    if (value === null) {
      return {
        ok: false,
        reason: `字段 ${field} 需要数字（不要带单位：写 228，不要写 "228mm"）`,
      };
    }
    if (field === "pcieVersion") value = Math.trunc(value);
    if (field === "capacityGb" && typeof raw === "string") {
      if (/\d\s*(?:tb|t)\b/i.test(raw.normalize("NFKC"))) value *= 1000;
    }
    return { ok: true, value };
  }
  if (field === "hasIgpu" || field === "hasFrontUsbC" || field === "hasDram") {
    if (typeof raw === "boolean") return { ok: true, value: raw };
    if (typeof raw === "string") {
      const compact = compactQuoteText(raw);
      if (["true", "yes", "是", "支持", "有"].includes(compact)) {
        return { ok: true, value: true };
      }
      if (["false", "no", "否", "不支持", "无"].includes(compact)) {
        return { ok: true, value: false };
      }
    }
    return { ok: false, reason: `字段 ${field} 需要布尔值` };
  }
  if (typeof raw === "string" || typeof raw === "number") {
    return { ok: true, value: canonicalString(field, raw) };
  }
  return { ok: false, reason: `字段 ${field} 的取值类型不受支持` };
}

/**
 * `sourceQuote` 必须真的包含被观测值本身（契约 v1.13）。
 *
 * 数值按独立 token 比对，避免 228 命中 1228；字符串按词边界/紧凑文本比对；
 * 数组要求每个元素都能定位；布尔值接受页面上常见的“是/否、支持/不支持”表述。
 */
export function sourceQuoteContainsValue(
  field: string,
  value: string | number | boolean | string[] | number[],
  sourceQuote: string,
): boolean {
  const canonical = canonicalizeSpecValue(field, value);
  if (!canonical.ok) return false;
  const canonicalValue = canonical.value;
  if (field === "powerConnectors" || field === "connectors") {
    return (
      Array.isArray(canonicalValue) &&
      canonicalValue.every((entry) => typeof entry === "string") &&
      connectorsAppear(sourceQuote, canonicalValue as string[])
    );
  }
  if (SPEC_STRING_ARRAY_FIELDS.has(field)) {
    return (
      Array.isArray(canonicalValue) &&
      canonicalValue.every(
        (entry) => typeof entry === "string" && textAppears(sourceQuote, entry),
      )
    );
  }
  if (SPEC_NUMBER_ARRAY_FIELDS.has(field)) {
    return (
      Array.isArray(canonicalValue) &&
      canonicalValue.every(
        (entry) => typeof entry === "number" && numberAppears(sourceQuote, entry),
      )
    );
  }
  if (typeof canonicalValue === "number") {
    if (["vramGb", "totalCapacityGb", "perStickGb", "capacityGb"].includes(field)) {
      return capacityAppears(sourceQuote, canonicalValue);
    }
    if (field === "pcieVersion") return pcieVersionAppears(sourceQuote, canonicalValue);
    return contextualNumberAppears(field, sourceQuote, canonicalValue);
  }
  if (typeof canonicalValue === "boolean") {
    return booleanAppears(sourceQuote, canonicalValue, field);
  }
  if (typeof canonicalValue === "string") {
    if (field === "socket") {
      if (textAppears(sourceQuote, canonicalValue)) return true;
      const upper = canonicalValue.toUpperCase();
      if (upper.startsWith("LGA")) {
        const rest = upper.slice(3);
        return (
          textAppears(sourceQuote, `FCLGA${rest}`) ||
          textAppears(sourceQuote, `CLGA${rest}`)
        );
      }
      return false;
    }
    return textAppears(sourceQuote, canonicalValue);
  }
  return false;
}

/** 校验一个品类字段及其值类型/范围；返回 null 表示合法。 */
export function validateSpecFieldValue(
  category: Category,
  field: string,
  value: string | number | boolean | string[] | number[],
): string | null {
  const allowed = ALLOWED_FIELDS[category];
  if (!allowed || !allowed.includes(field)) {
    return `字段 ${field} 不属于品类 ${category} 的可观测字段（可用：${allowed?.join(", ") ?? "无"}）`;
  }
  if (field === "chipset" && typeof value === "string") {
    const valid =
      category === "motherboard"
        ? /^[ABHXZ]\d{3,4}E?$/i.test(value)
        : category === "gpu"
          ? /^(?:RTX|GTX|RX|Arc|TITAN)\b/i.test(value)
          : true;
    if (!valid) {
      return `字段 chipset 的取值 ${JSON.stringify(value)} 不是可确认的${category === "gpu" ? " GPU 核心" : "主板芯片组"}`;
    }
  }
  if (SPEC_STRING_ARRAY_FIELDS.has(field)) {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      return `字段 ${field} 需要 string[]（如 ["8pin", "8pin"]）`;
    }
    return null;
  }
  if (SPEC_NUMBER_ARRAY_FIELDS.has(field)) {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "number")) {
      return `字段 ${field} 需要 number[]（如 [240, 360]）`;
    }
    return null;
  }
  if (NUMERIC_RANGES[field]) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `字段 ${field} 需要数字（不要带单位：写 228，不要写 "228mm"）`;
    }
    const [min, max] = NUMERIC_RANGES[field];
    if (value < min || value > max) {
      return `字段 ${field} 的取值 ${value} 超出合理范围 ${min}–${max}`;
    }
    return null;
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    return `字段 ${field} 的取值类型不受支持`;
  }
  return null;
}

/** 校验一批观测（纯函数，无 IO） */
export function validateSpecObservations(
  build: Build,
  observations: readonly SpecObservationInput[] | undefined,
): SpecObservationValidation {
  const accepted: SpecObservationInput[] = [];
  const rejected: RejectedObservation[] = [];
  if (!observations) return { accepted, rejected };

  for (const o of observations) {
    if (!Number.isInteger(o.itemIndex) || o.itemIndex < 0 || o.itemIndex >= build.items.length) {
      reject(
        rejected,
        o,
        `itemIndex 越界：${o.itemIndex}（共 ${build.items.length} 项，索引从 0 开始）`,
      );
      continue;
    }
    const category = build.items[o.itemIndex].category;
    const allowed = ALLOWED_FIELDS[category];
    if (!allowed || !allowed.includes(o.field)) {
      reject(
        rejected,
        o,
        `字段 ${o.field} 不属于品类 ${category} 的可观测字段（可用：${allowed?.join(", ") ?? "无"}）`,
      );
      continue;
    }
    if (!AUTHORITIES.includes(o.authority)) {
      reject(
        rejected,
        o,
        `权威等级非法：${String(o.authority)}（可用：S1-official / S2-curated / S3-aggregator / unknown）`,
      );
      continue;
    }
    if (typeof o.sourceUrl !== "string") {
      reject(rejected, o, "sourceUrl 必须是 http(s)");
      continue;
    }
    const urlIssue = observationUrlIssue(o.sourceUrl);
    if (urlIssue !== null) {
      reject(rejected, o, urlIssue);
      continue;
    }
    if (typeof o.sourceQuote !== "string" || o.sourceQuote.trim().length < 4) {
      reject(rejected, o, "sourceQuote 不能为空（必须是页面上逐字可搜到的句子，不要改写/概括）");
      continue;
    }
    if (Number.isNaN(Date.parse(o.fetchedAt))) {
      reject(
        rejected,
        o,
        `fetchedAt 不是合法时间：${String(o.fetchedAt)}（用 ISO 8601，如 2026-10-19T12:00:00+08:00）`,
      );
      continue;
    }
    const valueReason = validateSpecFieldValue(category, o.field, o.value);
    if (valueReason !== null) {
      reject(rejected, o, valueReason);
      continue;
    }
    if (!sourceQuoteContainsValue(o.field, o.value, o.sourceQuote)) {
      reject(
        rejected,
        o,
        `sourceQuote 未包含被观测值 ${JSON.stringify(o.value)}（${o.field}）；必须是页面上的逐字证据`,
      );
      continue;
    }
    accepted.push(o);
  }
  return { accepted, rejected };
}

/** 权威等级排序（越大越可信） */
export const AUTHORITY_ORDER: Record<SpecAuthority, number> = {
  "S1-official": 3,
  "S2-curated": 2,
  "S3-aggregator": 1,
  unknown: 0,
};
