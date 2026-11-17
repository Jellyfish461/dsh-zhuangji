/**
 * 体检回执与最终放行回执。
 *
 * `zhuangji_audit` 只说明“这次检查看到了什么”，不等于“可以定稿”。
 * 这里把检查结果绑定到 Build 内容哈希，`zhuangji_finalize` 再同时要求：
 *  - Build 来自 F1 工作流；
 *  - 审计回执未过期、硬伤为 0、没有未完成的补证任务；
 *  - 八大件都有 24 小时内价格与来源。
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Build } from "core";

export const AUDIT_RECEIPT_TTL_MS = 30 * 60 * 1000;
export const FINAL_RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

const RECEIPT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isReceiptId(value: unknown): value is string {
  return typeof value === "string" && RECEIPT_ID_RE.test(value);
}

function auditDir(dataRoot: string): string {
  return path.join(dataRoot, "audit-receipts");
}

function finalDir(dataRoot: string): string {
  return path.join(dataRoot, "final-receipts");
}

function auditPath(dataRoot: string, receiptId: string): string {
  return path.join(auditDir(dataRoot), `${receiptId}.json`);
}

function finalPath(dataRoot: string, receiptId: string): string {
  return path.join(finalDir(dataRoot), `${receiptId}.json`);
}

export interface AuditReceiptRecord {
  receiptId: string;
  buildId: string;
  buildHash: string;
  issuedAt: string;
  expiresAt: string;
  hardCount: number;
  riskCount: number;
  researchTargetCount: number;
  specObservationCount: number;
  readyForFinalize: boolean;
  verdict: string;
}

export interface FinalReceiptRecord {
  finalId: string;
  buildId: string;
  buildHash: string;
  totalCents: number;
  workflowId: string;
  auditReceiptId: string;
  issuedAt: string;
  expiresAt: string;
}

export async function issueAuditReceipt(
  dataRoot: string,
  input: {
    build: Build;
    buildHash: string;
    hardCount: number;
    riskCount: number;
    researchTargetCount: number;
    specObservationCount: number;
    readyForFinalize: boolean;
    verdict: string;
  },
  now = new Date().toISOString(),
): Promise<AuditReceiptRecord> {
  const receipt: AuditReceiptRecord = {
    receiptId: randomUUID(),
    buildId: input.build.id,
    buildHash: input.buildHash,
    issuedAt: now,
    expiresAt: new Date(Date.parse(now) + AUDIT_RECEIPT_TTL_MS).toISOString(),
    hardCount: input.hardCount,
    riskCount: input.riskCount,
    researchTargetCount: input.researchTargetCount,
    specObservationCount: input.specObservationCount,
    readyForFinalize: input.readyForFinalize,
    verdict: input.verdict,
  };
  await mkdir(auditDir(dataRoot), { recursive: true });
  await writeFile(
    auditPath(dataRoot, receipt.receiptId),
    JSON.stringify(receipt, null, 2),
    "utf8",
  );
  return receipt;
}

export async function readAuditReceipt(
  dataRoot: string,
  receiptId: string,
  now = new Date().toISOString(),
): Promise<{ receipt: AuditReceiptRecord | null; reason: string | null }> {
  if (!isReceiptId(receiptId)) {
    return { receipt: null, reason: "auditReceiptId 形状非法" };
  }
  try {
    const raw = await readFile(auditPath(dataRoot, receiptId), "utf8");
    const parsed = JSON.parse(raw) as AuditReceiptRecord;
    if (
      parsed.receiptId !== receiptId ||
      typeof parsed.buildHash !== "string" ||
      typeof parsed.buildId !== "string" ||
      typeof parsed.expiresAt !== "string" ||
      Number.isNaN(Date.parse(parsed.expiresAt)) ||
      Date.parse(parsed.expiresAt) <= Date.parse(now) ||
      typeof parsed.readyForFinalize !== "boolean"
    ) {
      return { receipt: null, reason: "体检回执不存在、已过期或形状非法" };
    }
    return { receipt: parsed, reason: null };
  } catch {
    return {
      receipt: null,
      reason: "体检回执不存在；请先调用 zhuangji_audit 取得 auditReceiptId",
    };
  }
}

export async function issueFinalReceipt(
  dataRoot: string,
  input: {
    build: Build;
    buildHash: string;
    workflowId: string;
    auditReceiptId: string;
  },
  now = new Date().toISOString(),
): Promise<FinalReceiptRecord> {
  const receipt: FinalReceiptRecord = {
    finalId: randomUUID(),
    buildId: input.build.id,
    buildHash: input.buildHash,
    totalCents: input.build.knownTotalCents,
    workflowId: input.workflowId,
    auditReceiptId: input.auditReceiptId,
    issuedAt: now,
    expiresAt: new Date(Date.parse(now) + FINAL_RECEIPT_TTL_MS).toISOString(),
  };
  await mkdir(finalDir(dataRoot), { recursive: true });
  await writeFile(
    finalPath(dataRoot, receipt.finalId),
    JSON.stringify(receipt, null, 2),
    "utf8",
  );
  return receipt;
}
