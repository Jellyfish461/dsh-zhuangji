/**
 * F1 价格/生成回执的本地存储（契约 v1.13 / D5、D6）。
 *
 * - 价格回执：`zhuangji_verify_price` 抓页后签发，TTL 1 小时、成功使用一次即删除；
 * - 生成回执：`zhuangji_build` 生成 Build 后签发，`zhuangji_audit` 复检时校验；
 * - 硬停止标记：同需求草案失败后，短期内禁止改走手工拼装路径。
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  buildContentHash,
  canonicalizeSpecValue,
  checkGenerationReceipt,
  type Build,
  type GenerationReceipt,
  type PricePageEvidence,
  type PricePageMember,
  type Requirement,
  type MarketPlatform,
  sourceQuoteContainsValue,
  validateSpecFieldValue,
  type SpecAuthority,
  type SpecObservationInput,
  type SpecPageEvidence,
  type SpecPageMember,
  type SpecPageObservationRequest,
  forbiddenSpecPageReason,
} from "core";

export const PRICE_RECEIPT_TTL_MS = 60 * 60 * 1000;
export const SPEC_RECEIPT_TTL_MS = 60 * 60 * 1000;
export const GENERATION_RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
export const HARD_STOP_TTL_MS = 30 * 60 * 1000;
const SPEC_AUTHORITIES: readonly SpecAuthority[] = [
  "S1-official",
  "S2-curated",
  "S3-aggregator",
  "unknown",
];

/** 回执 ID 由 randomUUID 生成；只接受 UUID，防止路径穿越。 */
const RECEIPT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isReceiptId(value: unknown): value is string {
  return typeof value === "string" && RECEIPT_ID_RE.test(value);
}

export interface PriceReceiptRecord {
  receiptId: string;
  kind: "product" | "estimate";
  sourceUrl: string;
  sourceTitle: string;
  sourceQuote: string;
  publishedAt: string;
  fetchedAt: string;
  contentHash: string;
  platform: MarketPlatform | null;
  members: PricePageMember[];
  bundleId: string | null;
  priceCents: number | null;
  estimatedMinCents: number | null;
  estimatedMaxCents: number | null;
  expiresAt: string;
}

export interface SpecReceiptRecord {
  receiptId: string;
  sourceUrl: string;
  sourceTitle: string;
  sourceId: string;
  authority: SpecAuthority;
  member: SpecPageMember;
  observations: SpecPageObservationRequest[];
  fetchedAt: string;
  contentHash: string;
  expiresAt: string;
}

interface StoredGenerationReceipt extends GenerationReceipt {
  buildId: string;
}

interface StoredHardStop {
  fingerprint: string;
  reason: string;
  createdAt: string;
  expiresAt: string;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

function receiptDir(dataRoot: string): string {
  return path.join(dataRoot, "price-receipts");
}

function generationDir(dataRoot: string): string {
  return path.join(dataRoot, "generation-receipts");
}

function specReceiptDir(dataRoot: string): string {
  return path.join(dataRoot, "spec-receipts");
}

function hardStopPath(dataRoot: string): string {
  return path.join(dataRoot, "hard-stop.json");
}

function priceReceiptPath(dataRoot: string, receiptId: string): string {
  return path.join(receiptDir(dataRoot), `${receiptId}.json`);
}

function generationReceiptPath(dataRoot: string, receiptId: string): string {
  return path.join(generationDir(dataRoot), `${receiptId}.json`);
}

function specReceiptPath(dataRoot: string, receiptId: string): string {
  return path.join(specReceiptDir(dataRoot), `${receiptId}.json`);
}

export function priceContentHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function issuePriceReceipt(
  dataRoot: string,
  input: {
    kind: "product" | "estimate";
    sourceUrl: string;
    evidence: PricePageEvidence;
    contentHash: string;
    members: PricePageMember[];
    bundleId: string | null;
    priceCents: number | null;
    estimatedMinCents: number | null;
    estimatedMaxCents: number | null;
  },
  now = new Date().toISOString(),
): Promise<PriceReceiptRecord> {
  const receipt: PriceReceiptRecord = {
    receiptId: randomUUID(),
    kind: input.kind,
    sourceUrl: input.sourceUrl,
    sourceTitle: input.evidence.sourceTitle,
    sourceQuote: input.evidence.sourceQuote,
    publishedAt: input.evidence.publishedAt,
    fetchedAt: now,
    contentHash: input.contentHash,
    platform: input.evidence.platform,
    members: input.members,
    bundleId: input.bundleId,
    priceCents: input.priceCents,
    estimatedMinCents: input.estimatedMinCents,
    estimatedMaxCents: input.estimatedMaxCents,
    expiresAt: new Date(Date.parse(now) + PRICE_RECEIPT_TTL_MS).toISOString(),
  };
  await mkdir(receiptDir(dataRoot), { recursive: true });
  await writeFile(
    priceReceiptPath(dataRoot, receipt.receiptId),
    JSON.stringify(receipt, null, 2),
    "utf8",
  );
  return receipt;
}

export async function readPriceReceipt(
  dataRoot: string,
  receiptId: string,
  now = new Date().toISOString(),
): Promise<{ receipt: PriceReceiptRecord | null; reason: string | null }> {
  if (typeof receiptId !== "string" || receiptId.trim() === "") {
    return { receipt: null, reason: "缺少 receiptId" };
  }
  if (!isReceiptId(receiptId)) {
    return { receipt: null, reason: "receiptId 形状非法" };
  }
  try {
    const raw = await readFile(priceReceiptPath(dataRoot, receiptId), "utf8");
    const parsed = JSON.parse(raw) as PriceReceiptRecord;
    if (
      parsed.receiptId !== receiptId ||
      (parsed.kind !== "product" && parsed.kind !== "estimate") ||
      typeof parsed.expiresAt !== "string" ||
      Number.isNaN(Date.parse(parsed.expiresAt)) ||
      Date.parse(parsed.expiresAt) <= Date.parse(now)
    ) {
      return { receipt: null, reason: "价格回执不存在、已过期或形状非法" };
    }
    return { receipt: parsed, reason: null };
  } catch {
    return { receipt: null, reason: "价格回执不存在；请先调用 zhuangji_verify_price 抓页" };
  }
}

export async function consumePriceReceipts(
  dataRoot: string,
  receiptIds: readonly string[],
): Promise<void> {
  for (const receiptId of [...new Set(receiptIds)]) {
    if (!isReceiptId(receiptId)) continue;
    try {
      await unlink(priceReceiptPath(dataRoot, receiptId));
    } catch {
      // 已被消费或文件不在：不影响本次结果
    }
  }
}

export async function issueSpecReceipt(
  dataRoot: string,
  input: {
    sourceUrl: string;
    evidence: SpecPageEvidence;
    contentHash: string;
    member: SpecPageMember;
  },
  now = new Date().toISOString(),
): Promise<SpecReceiptRecord> {
  const receipt: SpecReceiptRecord = {
    receiptId: randomUUID(),
    sourceUrl: input.sourceUrl,
    sourceTitle: input.evidence.sourceTitle,
    sourceId: input.evidence.sourceId,
    authority: input.evidence.authority,
    member: input.member,
    observations: input.evidence.observations,
    fetchedAt: now,
    contentHash: input.contentHash,
    expiresAt: new Date(Date.parse(now) + SPEC_RECEIPT_TTL_MS).toISOString(),
  };
  await mkdir(specReceiptDir(dataRoot), { recursive: true });
  await writeFile(
    specReceiptPath(dataRoot, receipt.receiptId),
    JSON.stringify(receipt, null, 2),
    "utf8",
  );
  return receipt;
}

export async function readSpecReceipt(
  dataRoot: string,
  receiptId: string,
  now = new Date().toISOString(),
): Promise<{ receipt: SpecReceiptRecord | null; reason: string | null }> {
  if (!isReceiptId(receiptId)) {
    return { receipt: null, reason: "规格 receiptId 形状非法" };
  }
  try {
    const raw = await readFile(specReceiptPath(dataRoot, receiptId), "utf8");
    const parsed = JSON.parse(raw) as SpecReceiptRecord;
    if (
      parsed.receiptId !== receiptId ||
      typeof parsed.expiresAt !== "string" ||
      Number.isNaN(Date.parse(parsed.expiresAt)) ||
      Date.parse(parsed.expiresAt) <= Date.parse(now) ||
      typeof parsed.sourceUrl !== "string" ||
      forbiddenSpecPageReason(parsed.sourceUrl) !== null ||
      typeof parsed.sourceTitle !== "string" ||
      typeof parsed.sourceId !== "string" ||
      !SPEC_AUTHORITIES.includes(parsed.authority) ||
      !parsed.member ||
      typeof parsed.member.category !== "string" ||
      typeof parsed.member.brand !== "string" ||
      typeof parsed.member.model !== "string" ||
      typeof parsed.member.targetRawText !== "string" ||
      !Array.isArray(parsed.observations) ||
      parsed.observations.length === 0 ||
      parsed.observations.some(
        (observation) =>
          !observation ||
          typeof observation.field !== "string" ||
          typeof observation.sourceQuote !== "string" ||
          !("value" in observation),
      )
    ) {
      return { receipt: null, reason: "规格回执不存在、已过期或形状非法" };
    }
    return { receipt: parsed, reason: null };
  } catch {
    return { receipt: null, reason: "规格回执不存在；请先调用 zhuangji_verify_spec 抓页" };
  }
}

function compactText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

export interface SpecReceiptResolution {
  observations: SpecObservationInput[];
  issues: Array<{ receiptId: string; reason: string }>;
}

export interface CandidateSpecResolution {
  declared: Record<string, string | number | boolean | string[] | number[]>;
  issues: string[];
  receiptIds: string[];
}

/**
 * 从一枚或多枚规格回执构造候选的 `declared`。
 * 模型填写的 declared 不参与合并；同字段出现不同回执值即拒绝候选。
 */
export async function resolveCandidateSpecs(
  dataRoot: string,
  receiptIds: readonly string[] | undefined,
  target: { category: string; brand: string; model: string; rawText: string },
  now = new Date().toISOString(),
): Promise<CandidateSpecResolution> {
  const declared: CandidateSpecResolution["declared"] = {};
  const issues: string[] = [];
  const acceptedIds: string[] = [];
  const ids = [...new Set(receiptIds ?? [])];
  if (ids.length === 0) {
    return {
      declared,
      issues: ["缺少 specReceiptIds；候选兼容性规格必须来自 zhuangji_verify_spec"],
      receiptIds: [],
    };
  }

  for (const receiptId of ids) {
    const read = await readSpecReceipt(dataRoot, receiptId, now);
    if (read.receipt === null) {
      issues.push(`${receiptId}: ${read.reason ?? "规格回执不可用"}`);
      continue;
    }
    const receipt = read.receipt;
    if (receipt.member.category !== target.category) {
      issues.push(
        `${receiptId}: 回执品类 ${receipt.member.category} 与候选 ${target.category} 不一致`,
      );
      continue;
    }
    const receiptModel = compactText(receipt.member.model);
    const targetModel = compactText(target.model);
    const receiptRawText = compactText(receipt.member.targetRawText);
    const targetRawText = compactText(target.rawText);
    const receiptBrand = compactText(receipt.member.brand);
    const targetBrand = compactText(target.brand);
    if (
      receiptModel.length < 4 ||
      targetModel !== receiptModel ||
      targetRawText !== receiptRawText ||
      (receiptBrand !== "" && targetBrand !== "" && receiptBrand !== targetBrand)
    ) {
      issues.push(`${receiptId}: 回执目标与候选品牌/完整型号不一致`);
      continue;
    }

    let conflict = false;
    const receiptValues: CandidateSpecResolution["declared"] = {};
    for (const observation of receipt.observations) {
      const canonical = canonicalizeSpecValue(observation.field, observation.value);
      if (!canonical.ok) {
        issues.push(`${receiptId}: ${canonical.reason}`);
        conflict = true;
        break;
      }
      const valueReason = validateSpecFieldValue(
        receipt.member.category,
        observation.field,
        canonical.value,
      );
      if (
        valueReason !== null ||
        !sourceQuoteContainsValue(observation.field, canonical.value, observation.sourceQuote)
      ) {
        issues.push(
          `${receiptId}: ${valueReason ?? `字段 ${observation.field} 的回执引用未包含目标值`}`,
        );
        conflict = true;
        break;
      }
      const previous = receiptValues[observation.field];
      if (
        previous !== undefined &&
        JSON.stringify(previous) !== JSON.stringify(canonical.value)
      ) {
        issues.push(
          `${receiptId}: 字段 ${observation.field} 与另一回执值冲突 ${JSON.stringify(
            previous,
          )} / ${JSON.stringify(canonical.value)}`,
        );
        conflict = true;
        break;
      }
      receiptValues[observation.field] = canonical.value;
    }
    if (conflict) continue;
    const mergeConflict = Object.entries(receiptValues).find(
      ([field, value]) =>
        declared[field] !== undefined && JSON.stringify(declared[field]) !== JSON.stringify(value),
    );
    if (mergeConflict) {
      const [field, value] = mergeConflict;
      issues.push(
        `${receiptId}: 字段 ${field} 与另一回执值冲突 ${JSON.stringify(
          declared[field],
        )} / ${JSON.stringify(value)}`,
      );
      continue;
    }
    Object.assign(declared, receiptValues);
    acceptedIds.push(receiptId);
  }

  return { declared, issues, receiptIds: acceptedIds };
}

/**
 * 把回执绑定到当前 Build 的条目。
 *
 * 回执不保存易变的 itemIndex，而是保存 category + targetRawText；每次使用时必须
 * 在当前 Build 中唯一命中。命中不到或命中多项都拒绝，避免把证据挂错件。
 */
export async function resolveSpecReceipts(
  dataRoot: string,
  build: Build,
  receiptIds: readonly string[] | undefined,
  now = new Date().toISOString(),
): Promise<SpecReceiptResolution> {
  const observations: SpecObservationInput[] = [];
  const issues: Array<{ receiptId: string; reason: string }> = [];
  for (const receiptId of [...new Set(receiptIds ?? [])]) {
    const read = await readSpecReceipt(dataRoot, receiptId, now);
    if (read.receipt === null) {
      issues.push({ receiptId, reason: read.reason ?? "规格回执不可用" });
      continue;
    }
    const receipt = read.receipt;
    const category = receipt.member.category;
    const targetRawText = compactText(receipt.member.targetRawText);
    if (targetRawText.length < 4) {
      issues.push({ receiptId, reason: "规格回执的 targetRawText 过短，无法安全绑定配置项" });
      continue;
    }
    const matches = build.items.flatMap((item, itemIndex) => {
      if (item.category !== category) return [];
      if (compactText(item.rawText) !== targetRawText) return [];
      return [itemIndex];
    });
    if (matches.length !== 1) {
      issues.push({
        receiptId,
        reason:
          matches.length === 0
            ? `规格回执 targetRawText ${JSON.stringify(receipt.member.targetRawText)} 未命中当前配置项`
            : `规格回执 targetRawText ${JSON.stringify(receipt.member.targetRawText)} 命中 ${matches.length} 个配置项`,
      });
      continue;
    }

    let receiptInvalid = false;
    const canonicalObservations: Array<{
      field: string;
      value: SpecPageObservationRequest["value"];
      sourceQuote: string;
    }> = [];
    for (const observation of receipt.observations) {
      const canonical = canonicalizeSpecValue(observation.field, observation.value);
      if (!canonical.ok) {
        issues.push({ receiptId, reason: canonical.reason });
        receiptInvalid = true;
        break;
      }
      const valueReason = validateSpecFieldValue(category, observation.field, canonical.value);
      if (
        valueReason !== null ||
        !sourceQuoteContainsValue(observation.field, canonical.value, observation.sourceQuote)
      ) {
        issues.push({
          receiptId,
          reason: valueReason ?? `字段 ${observation.field} 的回执引用未包含目标值`,
        });
        receiptInvalid = true;
        break;
      }
      canonicalObservations.push({
        field: observation.field,
        value: canonical.value,
        sourceQuote: observation.sourceQuote,
      });
    }
    if (receiptInvalid) continue;

    for (const observation of canonicalObservations) {
      observations.push({
        itemIndex: matches[0]!,
        field: observation.field,
        value: observation.value,
        authority: receipt.authority,
        sourceId: receipt.sourceId,
        sourceUrl: receipt.sourceUrl,
        sourceQuote: observation.sourceQuote,
        fetchedAt: receipt.fetchedAt,
      });
    }
  }
  return { observations, issues };
}

export async function issueGenerationReceipt(
  dataRoot: string,
  build: Build,
  now = new Date().toISOString(),
): Promise<GenerationReceipt> {
  const receipt: StoredGenerationReceipt = {
    receiptId: randomUUID(),
    issuedAt: now,
    expiresAt: new Date(Date.parse(now) + GENERATION_RECEIPT_TTL_MS).toISOString(),
    buildHash: buildContentHash(build),
    tool: "zhuangji_build",
    buildId: build.id,
  };
  await mkdir(generationDir(dataRoot), { recursive: true });
  await writeFile(
    generationReceiptPath(dataRoot, receipt.receiptId),
    JSON.stringify(receipt, null, 2),
    "utf8",
  );
  return {
    receiptId: receipt.receiptId,
    issuedAt: receipt.issuedAt,
    expiresAt: receipt.expiresAt,
    buildHash: receipt.buildHash,
    tool: "zhuangji_build",
  };
}

export async function verifyGenerationReceipt(
  dataRoot: string,
  build: Build,
  now = new Date().toISOString(),
): Promise<{ ok: boolean; reason: string | null }> {
  const local = checkGenerationReceipt(build, now);
  if (!local.ok) return local;
  const receipt = build.generationReceipt!;
  if (!isReceiptId(receipt.receiptId)) {
    return { ok: false, reason: "generationReceipt.receiptId 形状非法" };
  }
  try {
    const raw = await readFile(generationReceiptPath(dataRoot, receipt.receiptId), "utf8");
    const stored = JSON.parse(raw) as StoredGenerationReceipt;
    if (
      stored.receiptId !== receipt.receiptId ||
      stored.tool !== "zhuangji_build" ||
      stored.buildId !== build.id ||
      stored.buildHash !== receipt.buildHash ||
      stored.buildHash !== buildContentHash(build) ||
      typeof stored.expiresAt !== "string" ||
      Number.isNaN(Date.parse(stored.expiresAt)) ||
      Date.parse(stored.expiresAt) <= Date.parse(now)
    ) {
      return {
        ok: false,
        reason: "generationReceipt 与本地签发记录或当前配置内容不匹配。",
      };
    }
    return { ok: true, reason: null };
  } catch {
    return {
      ok: false,
      reason: "generationReceipt 没有对应的本地签发记录；不能把手工拼装的配置当成生成结果。",
    };
  }
}

function requirementFingerprint(requirement: Requirement): string {
  return createHash("sha256").update(stableStringify(requirement)).digest("hex");
}

export async function writeHardStop(
  dataRoot: string,
  requirement: Requirement,
  reason: string,
  now = new Date().toISOString(),
): Promise<void> {
  const record: StoredHardStop = {
    fingerprint: requirementFingerprint(requirement),
    reason,
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + HARD_STOP_TTL_MS).toISOString(),
  };
  await mkdir(dataRoot, { recursive: true });
  await writeFile(hardStopPath(dataRoot), JSON.stringify(record, null, 2), "utf8");
}

export async function readHardStop(
  dataRoot: string,
  requirement: Requirement,
  now = new Date().toISOString(),
): Promise<string | null> {
  try {
    const raw = await readFile(hardStopPath(dataRoot), "utf8");
    const record = JSON.parse(raw) as StoredHardStop;
    if (
      record.fingerprint !== requirementFingerprint(requirement) ||
      Date.parse(record.expiresAt) <= Date.parse(now)
    ) {
      return null;
    }
    return record.reason;
  } catch {
    return null;
  }
}

export async function clearHardStop(dataRoot: string): Promise<void> {
  try {
    await unlink(hardStopPath(dataRoot));
  } catch {
    // 没有标记：正常
  }
}
