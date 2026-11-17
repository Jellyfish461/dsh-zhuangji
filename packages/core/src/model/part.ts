/** 型号 Part 与分品类规格（10 号契约 §3）。字段完整性标记见注释：[req]=required / [opt]=optional（§1.6） */

import type { SpecAuthority } from "./authority.ts";
import type { Category } from "./category.ts";
import type { EvidenceGrade } from "./evidence.ts";
import type { VariantKey } from "./variant.ts";

export interface Part {
  /** 内部唯一 ID，稳定不变。见 §1.5（kebab-case，前缀 part-{category}-…） */
  id: string;
  category: Category;
  /** SKU 级唯一键，见 §2.2 */
  variantKey: VariantKey;

  brand: string; // 展示用品牌名，如 "影驰"
  brandKey: string; // 归一化小写键，如 "galax"
  model: string; // 规范化型号名，如 "GeForce RTX 5070 Ti 魔刃 OC"
  modelKey: string; // 归一化键，如 "5070ti-moren-oc"

  /** 标题匹配用别名。价格抽取器与配置单解析都依赖它 */
  aliases: string[];

  specs: PartSpecs;

  /**
   * 上市代际，用于"当前代/上一代/停产"筛选。
   * 🚨 v1.6：`eol` **不再单独表示"停产"** —— 它可能是"发布年份未知"。
   * 区分两者必须同时看 `releaseYear`（见下）。
   */
  lifecycle: "current" | "previous" | "eol";

  /**
   * 发布年份（契约 v1.6 §3.1）。`null` = 上游未提供，**不是**"很久以前"、也不是 0。
   *
   * 🚨 为什么必须有：构建器把"年份缺失"兜底为 `lifecycle: "eol"`，导致该字段语义过载——
   * 实测全库 11207 条 `eol` **全部**源于年份缺失，其中含在售产品（DeepCool AK620）
   * 与当代显卡（53 条 RTX 50 系）。此前 `releaseYear` 只用于构建期筛选后即丢弃，
   * 下游无法区分「未知」与「停产」。
   */
  releaseYear: number | null;

  /** 关联的证据记录 ID */
  evidenceIds: string[];

  /** 数据来源与更新时间，可审计 */
  sources: DataSourceRef[];

  /**
   * **字段级**来源等级（契约 v1.7 新增，可选）。
   *
   * 🚨 为什么需要它：`SpecAuthority` 是**字段级**概念（同一条 Part 的 `lengthMm` 可能来自官网、
   * 而 `noiseDb` 来自聚合站），但 `sources` 是 Part 级的。没有这个覆盖，
   * `gaps.ts` 只能按 Part 的最差来源一刀切——要么放过不该放过的字段，
   * 要么把整条 Part 判成低权威。
   *
   * 语义：`specAuthority[field]` 存在 → 用该等级；缺省 → 回退到 Part 级 `sources` 的最高等级。
   * 键名与 `specs` 的字段名一致（如 `"lengthMm"`）。
   */
  specAuthority?: Record<string, SpecAuthority>;

  /**
   * **字段级冲突**（契约 v1.8 新增，可选）：该字段有多个来源且取值不一致。
   *
   * 由 `resolveParts` 合并观测时写入；`gaps.ts` 据此产出 `specConflict` 缺口，
   * 且**该字段不得支撑 H 级结论**（T11）。
   */
  specConflicts?: string[];

  updatedAt: string; // ISO 8601
}

export type PartSpecs =
  | CpuSpecs
  | MotherboardSpecs
  | GpuSpecs
  | MemorySpecs
  | StorageSpecs
  | PsuSpecs
  | CoolerSpecs
  | CaseSpecs
  | ExtraSpecs;

export interface CpuSpecs {
  kind: "cpu";
  socket: string; // [req] 如 "AM5" / "LGA1851"
  cores: number; // [req] 性能核数
  threads: number; // [req]
  baseClockGhz: number; // [opt]
  boostClockGhz: number; // [opt]
  tdpW: number; // [req] 标称 TDP
  pl2W: number | null; // [opt] 持续功耗上限，null = 未公布
  hasIgpu: boolean; // [req] 是否含核显（决定是否需要独显）
  memoryTypes: ("DDR4" | "DDR5")[]; // [req]
  maxMemoryMts: number; // [opt] 官方支持的最高内存频率
  pcieVersion: number; // [opt]
  pcieLanes: number | null; // [opt]
  generation: string; // [req] 如 "Zen5" / "Arrow Lake"
}

export interface MotherboardSpecs {
  kind: "motherboard";
  socket: string; // [req]
  chipset: string; // [req] 如 "X870E"
  formFactor: "ATX" | "MATX" | "ITX" | "EATX"; // [req]
  memoryType: "DDR4" | "DDR5"; // [req]
  memorySlots: number; // [req]
  maxMemoryMts: number; // [opt] 官方支持最高频率
  vrmPhases: number | null; // [opt] 供电相数
  m2Slots: number; // [req]
  sataPorts: number; // [opt]
  hasFrontUsbC: boolean; // [req] 前置 Type-C header
  /** BIOS 支持的最低 CPU 代际（新 U 配旧板可能需刷 BIOS） */
  biosMinCpuGeneration: string | null; // [opt]
}

export interface GpuSpecs {
  kind: "gpu";
  chipset: string; // [req] 如 "RTX 5070 Ti"
  vramGb: number; // [req]
  vramType: string; // [opt] 如 "GDDR7"
  lengthMm: number; // [req] 决定机箱兼容性
  thicknessSlots: number; // [opt]
  powerConnectors: string[]; // [req] 如 ["12V-2x6"] / ["8pin","8pin"]
  tdpW: number; // [req]
  peakPowerW: number | null; // [opt] 瞬时尖峰，电源选型关键
  pcieVersion: number; // [opt]
  pcieLanes: number | null; // [opt] 注意 x8/x16 差异
}

export interface MemorySpecs {
  kind: "memory";
  memoryType: "DDR4" | "DDR5"; // [req]
  totalCapacityGb: number; // [req]
  kitCount: number; // [req] 套装条数，1 = 单条
  perStickGb: number; // [req]
  speedMts: number; // [req]
  casLatency: number | null; // [opt] CL
  rank: "single" | "dual" | null; // [opt] 影响高频可达性
  voltage: number | null; // [opt]
  expoProfile: boolean; // [req] 是否支持 EXPO
  xmpProfile: boolean; // [req] 是否支持 XMP
}

export interface StorageSpecs {
  kind: "storage";
  interface: "NVMe" | "SATA"; // [req]
  capacityGb: number; // [req]
  nand: "TLC" | "QLC" | null; // [opt]
  hasDram: boolean | null; // [opt] DRAM-less 显著影响体验
  tbw: number | null; // [opt]
  formFactor: string; // [opt] 如 "M.2 2280"
  pcieVersion: number | null; // [opt]
}

export interface PsuSpecs {
  kind: "psu";
  wattageW: number; // [req] 额定功率
  efficiency: string | null; // [opt] 如 "80Plus Gold"
  modular: "full" | "semi" | "none" | null; // [opt]
  lengthMm: number | null; // [opt]
  connectors: string[]; // [opt] 如 ["12V-2x6", "8pin x4"]
  atxVersion: string | null; // [opt]
}

export interface CoolerSpecs {
  kind: "cooler";
  type: "air" | "aio"; // [req]
  /** 解热能力参考值（W）—— 派生规则用它对比 CPU 功耗 */
  tdpRatingW: number; // [req]
  heightMm: number | null; // [opt] 风冷必需
  radiatorSizeMm: number | null; // [opt] 水冷必需，如 360
  supportedSockets: string[]; // [req] 扣具支持
  noiseDb: number | null; // [opt]
}

export interface CaseSpecs {
  kind: "case";
  supportedFormFactors: ("ATX" | "MATX" | "ITX" | "EATX")[]; // [req]
  maxGpuLengthMm: number; // [req]
  maxCoolerHeightMm: number; // [req]
  radiatorSupport: number[]; // [opt] 支持的冷排尺寸，如 [240, 360]
  fanSlots: number; // [opt]
  includedFans: number; // [opt]
  frontUsbC: boolean; // [opt]
}

export interface ExtraSpecs {
  kind: "extra";
  /** 外围配件用宽松规格，不做派生规则 */
  [key: string]: unknown;
}

/** 数据来源引用（10 号契约 §3.3） */
export interface DataSourceRef {
  /** 来源标识，见 §5.2 的 PriceSourceId */
  sourceId: string;
  /** 可点击回查的 URL。若为官方 API 则填文档 URL */
  url: string | null;
  /** 该来源的采集时间 */
  fetchedAt: string;
  /** 证据等级（价格/时效轴），见 §5.3 */
  grade: EvidenceGrade;
  /**
   * 规格权威等级（权威轴），见 §5.4。v1.2 新增。
   * 可选；省略时视为 "unknown"，按最低等级处理。
   * 🚨 与 grade 是两个独立的轴，不可互相替代。
   */
  authority?: SpecAuthority;
}
