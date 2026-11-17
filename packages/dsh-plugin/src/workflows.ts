/**
 * F1 工作流状态（服务端持久化）。
 *
 * `planOnly` 只返回搜索计划时，模型很容易随后手工拼一份 Build 直接交给
 * `zhuangji_audit`，把 F3 体检包装成 F1 定稿。这里按 DSH 会话身份记录
 * “该会话已经进入 F1”这一事实，使 Build/audit 不再只依赖模型可填的
 * `origin.kind`。
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Build } from "core";

export const F1_WORKFLOW_TTL_MS = 2 * 60 * 60 * 1000;

export interface ToolExecutionLike {
  readonly agent?: {
    readonly id?: unknown;
  } | null;
}

export interface F1WorkflowRecord {
  workflowId: string;
  sessionHash: string;
  requirementHash: string;
  status: "planned" | "generated";
  createdAt: string;
  expiresAt: string;
  generated: GeneratedBuildRecord[];
}

export interface GeneratedBuildRecord {
  buildId: string;
  buildHash: string;
  /** 生成时的完整 Build，供 audit/finalize 按 buildId 复用，避免模型重抄大 JSON。 */
  snapshot?: Build;
}

export interface GeneratedBuildBinding {
  id: string;
  contentHash: string;
  snapshot?: Build;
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

export function requirementFingerprint(requirement: unknown): string {
  return createHash("sha256").update(stableStringify(requirement)).digest("hex");
}

/** 只接受字符串会话 id；缺失时返回 null，不伪造身份。 */
export function sessionIdOf(exec: ToolExecutionLike | undefined): string | null {
  const id = exec?.agent?.id;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}

function sessionHashOf(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

function workflowDir(dataRoot: string): string {
  return path.join(dataRoot, "f1-workflows");
}

function workflowPath(dataRoot: string, sessionHash: string): string {
  return path.join(workflowDir(dataRoot), `${sessionHash}.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseWorkflow(raw: string, sessionHash: string): F1WorkflowRecord | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;
    if (
      typeof parsed.workflowId !== "string" ||
      parsed.sessionHash !== sessionHash ||
      typeof parsed.requirementHash !== "string" ||
      (parsed.status !== "planned" && parsed.status !== "generated") ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.expiresAt !== "string" ||
      !Array.isArray(parsed.generated) ||
      parsed.generated.some(
        (entry) =>
          !isRecord(entry) ||
          typeof entry.buildId !== "string" ||
          typeof entry.buildHash !== "string" ||
          (entry.snapshot !== undefined && !isRecord(entry.snapshot)),
      ) ||
      Number.isNaN(Date.parse(parsed.expiresAt))
    ) {
      return null;
    }
    return {
      workflowId: parsed.workflowId,
      sessionHash,
      requirementHash: parsed.requirementHash,
      status: parsed.status,
      createdAt: parsed.createdAt,
      expiresAt: parsed.expiresAt,
      generated: parsed.generated.map((entry) => ({
        buildId: entry.buildId as string,
        buildHash: entry.buildHash as string,
        ...(isRecord(entry.snapshot) ? { snapshot: entry.snapshot as unknown as Build } : {}),
      })),
    };
  } catch {
    return null;
  }
}

export async function beginF1Workflow(
  dataRoot: string,
  sessionId: string,
  requirementHash: string,
  now = new Date().toISOString(),
): Promise<F1WorkflowRecord> {
  const sessionHash = sessionHashOf(sessionId);
  const record: F1WorkflowRecord = {
    workflowId: randomUUID(),
    sessionHash,
    requirementHash,
    status: "planned",
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + F1_WORKFLOW_TTL_MS).toISOString(),
    generated: [],
  };
  await mkdir(workflowDir(dataRoot), { recursive: true });
  await writeFile(workflowPath(dataRoot, sessionHash), JSON.stringify(record, null, 2), "utf8");
  return record;
}

export async function readF1Workflow(
  dataRoot: string,
  sessionId: string,
  now = new Date().toISOString(),
): Promise<F1WorkflowRecord | null> {
  const sessionHash = sessionHashOf(sessionId);
  try {
    const raw = await readFile(workflowPath(dataRoot, sessionHash), "utf8");
    const record = parseWorkflow(raw, sessionHash);
    if (record === null || Date.parse(record.expiresAt) <= Date.parse(now)) return null;
    return record;
  } catch {
    return null;
  }
}

export async function bindGeneratedBuilds(
  dataRoot: string,
  sessionId: string,
  workflowId: string,
  builds: GeneratedBuildBinding[],
  now = new Date().toISOString(),
): Promise<{ ok: boolean; reason: string | null; workflow: F1WorkflowRecord | null }> {
  const current = await readF1Workflow(dataRoot, sessionId, now);
  if (current === null || current.workflowId !== workflowId) {
    return { ok: false, reason: "F1 工作流不存在、已过期或不属于当前会话", workflow: null };
  }
  const known = new Map(
    current.generated.map((entry) => [
      entry.buildId,
      { buildHash: entry.buildHash, snapshot: entry.snapshot },
    ]),
  );
  for (const build of builds) {
    const previous = known.get(build.id);
    known.set(build.id, {
      buildHash: build.contentHash,
      snapshot: build.snapshot ?? previous?.snapshot,
    });
  }
  const next: F1WorkflowRecord = {
    ...current,
    status: "generated",
    generated: [...known].map(([buildId, entry]) => ({
      buildId,
      buildHash: entry.buildHash,
      ...(entry.snapshot !== undefined ? { snapshot: entry.snapshot } : {}),
    })),
  };
  await writeFile(
    workflowPath(dataRoot, current.sessionHash),
    JSON.stringify(next, null, 2),
    "utf8",
  );
  return { ok: true, reason: null, workflow: next };
}

export function workflowBindsBuild(
  workflow: F1WorkflowRecord,
  buildId: string,
  buildHash: string,
): boolean {
  return workflow.generated.some(
    (entry) => entry.buildId === buildId && entry.buildHash === buildHash,
  );
}

/** 按 buildId 取当前工作流保存的生成快照；没有快照时返回 null。 */
export function workflowBuildSnapshot(
  workflow: F1WorkflowRecord,
  buildId: string,
): Build | null {
  return workflow.generated.find((entry) => entry.buildId === buildId)?.snapshot ?? null;
}
