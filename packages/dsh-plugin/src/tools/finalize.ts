/**
 * zhuangji_finalize：F1 最终放行闸。
 *
 * 只接受同一会话 F1 工作流生成、带有效 generationReceipt、且已通过
 * zhuangji_audit 的 Build。八大件价格、审计回执、工作流绑定缺一不可。
 */

import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  buildContentHash,
  validateBuildInput,
  type Build,
  type BuildItem,
} from "core";

import { getCatalog } from "../catalog-loader.ts";
import { issueFinalReceipt, readAuditReceipt } from "../finality.ts";
import { verifyGenerationReceipt } from "../receipts.ts";
import {
  readF1Workflow,
  sessionIdOf,
  workflowBuildSnapshot,
  workflowBindsBuild,
  type ToolExecutionLike,
} from "../workflows.ts";
import { PLUGIN_VERSION } from "../version.ts";

const REQUIRED_CATEGORIES: readonly BuildItem["category"][] = [
  "cpu",
  "motherboard",
  "gpu",
  "memory",
  "storage",
  "psu",
  "cooler",
  "case",
];
const PRICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderFinalizeValue(value: unknown): string {
  const data = isRecord(value) ? value : null;
  if (data?.ok !== true) {
    const blockers = Array.isArray(data?.blockers) ? data.blockers : [];
    return [
      `【结论】最终放行被拒绝：${String(data?.reason ?? "缺少必要条件")}`,
      ...blockers.map((blocker) => `  - ${String(blocker)}`),
      "【最终性】没有 finalId 就不能写“定稿/最终配置/闭眼买/最稳”。",
    ].join("\n");
  }
  const receipt = isRecord(data.finalReceipt) ? data.finalReceipt : null;
  return [
    "【结论】最终放行已通过，可以称为最终完整配置单。",
    "",
    "【数据】",
    `  finalId：${String(receipt?.finalId ?? "")}`,
    `  Build：${String(receipt?.buildId ?? "")}`,
    `  合计：${(Number(receipt?.totalCents ?? 0) / 100).toFixed(2)} 元`,
    `  体检回执：${String(receipt?.auditReceiptId ?? "")}`,
    `  F1 工作流：${String(receipt?.workflowId ?? "")}`,
    `  有效期至：${String(receipt?.expiresAt ?? "")}`,
    "",
    `【生成版本】${PLUGIN_VERSION}`,
  ].join("\n");
}

function priceBlockers(build: Build, now: string): string[] {
  const blockers: string[] = [];
  const categories = new Set(build.items.map((item) => item.category));
  const missing = REQUIRED_CATEGORIES.filter((category) => !categories.has(category));
  if (missing.length > 0) blockers.push(`缺少必备品类：${missing.join("、")}`);

  const nowMs = Date.parse(now);
  for (const item of build.items) {
    if (!REQUIRED_CATEGORIES.includes(item.category)) continue;
    if (item.priceCents === null || item.priceCents <= 0) {
      blockers.push(`${item.category}「${item.rawText}」没有确认价格`);
      continue;
    }
    if (item.priceRefs.length === 0) {
      blockers.push(`${item.category}「${item.rawText}」缺少价格来源`);
      continue;
    }
    const fresh = item.priceRefs.some((ref) => {
      const observed = Date.parse(ref.observedAt);
      if (Number.isNaN(observed)) return false;
      const age = nowMs - observed;
      return age >= -5 * 60 * 1000 && age <= PRICE_MAX_AGE_MS;
    });
    if (!fresh) {
      blockers.push(`${item.category}「${item.rawText}」价格不在 24 小时内，需要重新确认`);
    }
  }
  if (build.totalIsComplete !== true) blockers.push("合计不完整：仍有配件缺价");
  if (build.knownTotalCents <= 0) blockers.push("合计金额无效");
  if (build.budgetStatus === "infeasible") blockers.push("配置状态为 infeasible");
  return blockers;
}

export function createFinalizeTool(dataRoot: string) {
  return defineTool({
    name: "zhuangji_finalize",
    parameters: {
      build: {
        type: "object",
        additionalProperties: true,
        description:
          "（与 buildId 二选一）zhuangji_build 生成的完整 Build；必须保留 generationReceipt、priceCents 与 priceRefs。" +
          "优先用 buildId 让服务端读取生成快照。",
      },
      buildId: {
        type: "string",
        description:
          "（推荐）zhuangji_build 返回的 Build ID。服务端会从当前 F1 工作流读取生成快照，" +
          "不需要模型重新抄写完整 JSON。",
      },
      auditReceiptId: {
        type: "string",
        required: true,
        description: "zhuangji_audit 返回的 auditReceipt.receiptId。",
      },
      f1WorkflowId: {
        type: "string",
        description: "zhuangji_build(planOnly=true) 返回或生成结果里绑定的 F1 工作流 ID。",
      },
    },
    description:
      "F1 最终放行闸：校验生成回执、F1 工作流、体检回执、八大件价格与 24 小时时效。" +
      "只有本工具返回 ok=true/finalId 后，才能把配置称为定稿。",
    timeoutMs: 5_000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderFinalizeValue(value) }],
    },
    execute: async (args, exec) => {
      const fail = (reason: string, blockers: string[] = []) =>
        ({ ok: false, reason, blockers }) as unknown as Record<string, JsonValue>;
      const now = new Date().toISOString();
      const sessionId = sessionIdOf(exec as unknown as ToolExecutionLike);
      if (sessionId === null) {
        return fail("无法取得当前 DSH 会话身份，不能放行最终配置", [
          "finalize 必须在真实会话内调用",
        ]);
      }
      const workflow = await readF1Workflow(dataRoot, sessionId, now);
      if (workflow === null) {
        return fail("当前会话没有有效的 F1 工作流；不能把独立 F3 体检结果当成定稿", [
          "请先重新调用 zhuangji_build(planOnly=true) 并走完生成流程",
        ]);
      }
      if (
        typeof args.f1WorkflowId === "string" &&
        args.f1WorkflowId.trim() !== "" &&
        args.f1WorkflowId.trim() !== workflow.workflowId
      ) {
        return fail("f1WorkflowId 与当前会话的 F1 工作流不一致", [
          `当前工作流：${workflow.workflowId}`,
        ]);
      }

      let rawBuild: unknown = args.build;
      const requestedBuildId =
        typeof args.buildId === "string" && args.buildId.trim() !== ""
          ? args.buildId.trim()
          : null;
      if ((rawBuild === undefined || rawBuild === null) && requestedBuildId !== null) {
        rawBuild = workflowBuildSnapshot(workflow, requestedBuildId);
        if (rawBuild === null) {
          return fail("当前 F1 工作流没有该 Build 的生成快照", [
            `buildId=${requestedBuildId} 不在本会话生成记录中`,
            "请重新调用 zhuangji_build，或把完整 build 原样传入",
          ]);
        }
      }
      if (rawBuild === undefined || rawBuild === null) {
        return fail("必须提供 build 或 buildId", [
          "buildId 来自 zhuangji_build 的返回结果；没有它不能核对生成回执与价格",
        ]);
      }
      const catalog = await getCatalog();
      const { build: normalized } = validateBuildInput(rawBuild, catalog, now);
      if (requestedBuildId !== null && normalized.id !== requestedBuildId) {
        return fail("buildId 与传入 Build 不一致", [
          `buildId=${requestedBuildId}，Build.id=${normalized.id}`,
        ]);
      }
      const buildHash = buildContentHash(normalized);
      if (normalized.origin.kind !== "generated") {
        return fail("最终配置必须来自 zhuangji_build 生成，不能是手工拼装", [
          "Build.origin.kind 不是 generated",
        ]);
      }
      if (!workflowBindsBuild(workflow, normalized.id, buildHash)) {
        return fail("该 Build 不在当前 F1 工作流的生成记录中", [
          "可能被手工改写，或来自其他会话/旧工作流",
        ]);
      }
      const generation = await verifyGenerationReceipt(dataRoot, normalized, now);
      if (!generation.ok) {
        return fail(generation.reason ?? "生成回执无效", ["generationReceipt 校验失败"]);
      }

      const auditRead = await readAuditReceipt(dataRoot, args.auditReceiptId, now);
      if (auditRead.receipt === null) {
        return fail(auditRead.reason ?? "体检回执无效", [
          "请重新调用 zhuangji_audit 并交回新的 auditReceiptId",
        ]);
      }
      const audit = auditRead.receipt;
      if (audit.buildHash !== buildHash || audit.buildId !== normalized.id) {
        return fail("体检回执与当前 Build 不匹配", [
          "Build 在体检后被改动过，或回执来自另一份配置",
        ]);
      }
      if (!audit.readyForFinalize) {
        return fail("体检回执为不可放行状态", [
          `硬伤 ${audit.hardCount} 条，未完成补证 ${audit.researchTargetCount} 项`,
        ]);
      }

      const blockers = priceBlockers(normalized, now);
      if (blockers.length > 0) {
        return fail("八大件价格/来源/时效不完整", blockers);
      }

      const finalReceipt = await issueFinalReceipt(
        dataRoot,
        {
          build: normalized,
          buildHash,
          workflowId: workflow.workflowId,
          auditReceiptId: audit.receiptId,
        },
        now,
      );
      return {
        ok: true,
        finalReceipt: finalReceipt as unknown as JsonValue,
      };
    },
  });
}
