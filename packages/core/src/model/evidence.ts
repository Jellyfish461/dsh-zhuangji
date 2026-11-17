/** 证据（品控）（10 号契约 §5.3 / §6） */

export type EvidenceGrade =
  | "E1" // 实时商品页 / 官方 API —— 可作排序冠军
  | "E2" // 第三方聚合站
  | "E3"; // 搜索片段 / 模型推断 —— 仅作线索

export interface EvidenceRecord {
  id: string;
  subjectPartId: string;
  kind: EvidenceKind;

  /** 结构化取值。形状由 kind 决定 */
  value: Record<string, unknown>;

  /** 🚨 样本量。低于阈值不得出结论 */
  sampleSize: number | null;

  confidence: Confidence;
  /** 数据窗口，如近 90 天 */
  windowDays: number | null;

  collectedAt: string;
  source: EvidenceSource;
  notes: string;
}

export type EvidenceKind =
  | "officialRecall" // A级：官方召回/固件公告
  | "rmaRate" // A级：公开返修率统计（罕见但有真数据）
  | "warrantyPolicy" // B级：保修政策与售后能力
  | "platformReviewStats" // C级：平台评价结构化统计
  | "complaintStats" // C级：投诉平台结构化统计（v1.1 新增）
  | "mediaFailureReport" // C级：媒体长期故障跟踪
  | "communityMention" // D级：社区口碑（仅作风险线索）
  | "userAnnotation"; // 用户手动标记

export type Confidence = "high" | "medium" | "low" | "insufficient";

export interface EvidenceSource {
  type: "official" | "retailer" | "aggregator" | "media" | "community" | "user" | "complaint"; // v1.1 新增：消费者投诉平台
  ref: string; // URL 或文档标识
  fetchedAt: string;
}

export interface EvidenceCard {
  subjectPartId: string;
  displayName: string;
  /** 综合置信度 —— 取所有记录中的最低值，不取平均 */
  overallConfidence: Confidence;
  records: EvidenceRecord[];
  /** 结论性风险提示。无足够证据时为空数组，禁止编造 */
  riskNotices: string[];
}
