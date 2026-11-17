/** 规格权威等级（10 号契约 §5.4，v1.2 新增）。与 EvidenceGrade（价格/时效轴）正交，不可互相替代、不可合并 */

export type SpecAuthority =
  | "S1-official" // 厂商官方：官网规格页、官方规格书 PDF、官方 QVL
  | "S2-curated" // 结构化第三方数据库：有 schema、有 CI 校验、有社区维护
  | "S3-aggregator" // 聚合/媒体站：ZOL、PConline
  | "unknown"; // 未标注 —— 按最低处理

/** 带权威分级的规格值 */
export interface SpecValue<T> {
  /** 采用的值：来自最高等级来源 */
  value: T;
  /** 采用值的权威等级 */
  authority: SpecAuthority;
  /** 所有来源的取值，用于审计与呈现分歧 */
  observations: SpecObservation<T>[];
  /** 是否存在来源间分歧 */
  hasConflict: boolean;
}

export interface SpecObservation<T> {
  value: T;
  authority: SpecAuthority;
  sourceId: string;
  sourceUrl: string | null;
  fetchedAt: string;
}

/**
 * **运行时观测输入**（契约 v1.8，R2）：agent 检索到一条规格后提交给插件的形状。
 *
 * 🚨 与 `SpecObservation` 的区别：这里多一个 `sourceQuote`（页面上的**逐字**引用）
 * 和 `itemIndex`（配置单项）。没有逐字引用就无法区分"页面真写了"和"模型觉得应该是"——
 * 后者一律按 `unknown` 处理，不得入库。
 *
 * 插件运行期不直接接收本类型：`zhuangji_verify_spec` 抓页签回执后，由插件把回执
 * 转成此内部形状；权威等级与引用均来自工具抓取结果。
 */
export interface SpecObservationInput {
  /** 对应 `Build.items` 的下标 */
  itemIndex: number;
  /** 字段名（与 `specs` 一致，如 `"lengthMm"`、`"wattageW"`） */
  field: string;
  value: string | number | boolean | string[] | number[];
  authority: SpecAuthority;
  /** 来源标识（如 `"asus-official"`），自由字符串，用于审计 */
  sourceId: string;
  /** 必须是实际打开过的内容页，不能是搜索结果页 */
  sourceUrl: string;
  /** 页面上**逐字**可搜到的证据 */
  sourceQuote: string;
  fetchedAt: string;
}
