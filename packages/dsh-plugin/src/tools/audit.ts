/**
 * zhuangji_audit 工具（F3 配置体检，T-4.2）。
 *
 * 薄壳约定（design/16 §9）：
 *  - execute 不含业务逻辑：取型号库 → 组装 ReportContext → 全部转发 core
 *  - output.render 只把 core 的字符串投影包一层 ContentBlock
 *    （design/16 §7.1：render 返回 ContentBlock[]，不是 string）
 *  - 输出默认给结论层；数据层/依据层在 execute 返回的完整 JSON 里，
 *    模型被追问时可自行展开（skill 正文约定，见 src/skill.ts）
 */

import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  auditBuild,
  buildContentHash,
  buildResearchTargets,
  derivedRules,
  parseCompactBuild,
  reconcileBuildTitles,
  renderProjection,
  validateBuildInput,
  validateDeclaredEvidence,
  type ReportContext,
  type ReportProjection,
} from "core";

import { getCatalog } from "../catalog-loader.ts";
import { getManualRules } from "../manual-rules-loader.ts";
import { getPlatformTableForContext } from "../platform-table-loader.ts";
import { PLUGIN_VERSION } from "../version.ts";
import { resolveSpecReceipts, verifyGenerationReceipt } from "../receipts.ts";
import { issueAuditReceipt } from "../finality.ts";
import {
  readF1Workflow,
  sessionIdOf,
  workflowBuildSnapshot,
  workflowBindsBuild,
  type ToolExecutionLike,
} from "../workflows.ts";

/** 结论层渲染的兜底：投影缺失时如实报告，绝不编造一份"正常"的报告 */
function renderAuditValue(value: unknown): string {
  const rejected = value as { rejected?: boolean; reason?: string } | null;
  if (rejected?.rejected === true) {
    return `体检被拒绝：${rejected.reason ?? "生成的配置单缺少有效回执"}`;
  }
  const inputError = value as
    | { inputError?: string; inputErrors?: Array<{ line: number; message: string }> }
    | null;
  if (typeof inputError?.inputError === "string") {
    const details = (inputError.inputErrors ?? [])
      .map((error) => `  第 ${error.line} 行：${error.message}`)
      .join("\n");
    return `体检未执行：${inputError.inputError}${details ? `\n${details}` : ""}`;
  }
  const projection = (value as { projection?: ReportProjection } | null)?.projection;
  if (!projection) {
    return `体检返回异常：结果中缺少 projection 字段，无法渲染。原始值前 500 字：${JSON.stringify(value)?.slice(0, 500) ?? "(null)"}`;
  }
  const text = renderProjection(projection, "conclusion");
  const obs = value as
    | {
        specObservationAccepted?: number;
        specObservationAcceptedFacts?: Array<{
          itemIndex: number;
          field: string;
          authority: string;
          sourceId: string;
        }>;
        specReceiptIssues?: Array<{ receiptId: string; reason: string }>;
        declaredEvidenceIssues?: Array<{
          itemIndex: number;
          field: string;
          reason: string;
        }>;
        researchRequired?: boolean;
        readyForFinalize?: boolean;
        auditReceipt?: { receiptId: string; expiresAt: string };
        researchTargets?: Array<{
          category: string;
          targetRawText: string;
          missingFields: string[];
          query: string;
        }>;
      }
    | null;
  const accepted = obs?.specObservationAccepted;
  const acceptedFacts = obs?.specObservationAcceptedFacts ?? [];
  const acceptedByItem = new Map<number, typeof acceptedFacts>();
  for (const fact of acceptedFacts) {
    const list = acceptedByItem.get(fact.itemIndex) ?? [];
    list.push(fact);
    acceptedByItem.set(fact.itemIndex, list);
  }
  const obsLines: string[] = [];
  if (typeof accepted === "number") {
    obsLines.push(
      `【规格回执】已采纳 ${accepted} 条${
        (obs?.specReceiptIssues?.length ?? 0) > 0
          ? `，未采纳 ${obs?.specReceiptIssues?.length ?? 0} 条`
          : ""
      }`,
    );
  }
  for (const issue of obs?.specReceiptIssues ?? []) {
    obsLines.push(`  - 回执 ${issue.receiptId}：${issue.reason}`);
  }
  for (const issue of obs?.declaredEvidenceIssues ?? []) {
    obsLines.push(
      `  - 第 ${issue.itemIndex + 1} 项 / ${issue.field}：${issue.reason}（已剔除，不参与体检）`,
    );
  }
  const data = projection.data;
  const coverageLines: string[] = [];
  if (data.items.length > 0) {
    coverageLines.push("【逐项覆盖】");
    data.items.forEach((it, i) => {
      const facts = acceptedByItem.get(i) ?? [];
      const strong = facts.filter(
        (fact) => fact.authority === "S1-official" || fact.authority === "S2-curated",
      );
      const observationStatus =
        facts.length === 0
          ? null
          : strong.length > 0
            ? `部分官网观测（${strong.map((fact) => fact.field).join("、")}）`
            : `仅有低权威观测（${facts.map((fact) => fact.field).join("、")}）`;
      const status = it.partId
        ? "已指定 partId（需核对）"
        : observationStatus ??
          (it.declared ? "仅原文声明（已校验归属）" : "未提供官方参数");
      coverageLines.push(`  ${i + 1}. ${it.category}「${it.rawText}」—— ${status}`);
    });
  }
  const extra = [...obsLines, ...coverageLines];
  if (obs?.researchRequired === true && (obs.researchTargets?.length ?? 0) > 0) {
    extra.push("【自动核查任务】必须先联网补证，不能先向用户索要这些参数：");
    (obs.researchTargets ?? []).forEach((target, index) => {
      extra.push(
        `  ${index + 1}. [${target.category}] ${target.targetRawText}`,
        `     缺口：${target.missingFields.join("、")}`,
        `     搜索：${target.query}`,
      );
    });
    extra.push(
      "  多套配置先调用 zhuangji_research_plan（会自动 web_search）；" +
        "再对返回的 S1/S2 内容页调用 zhuangji_verify_spec，取得回执后重新调用本工具。",
    );
  }
  if (obs?.readyForFinalize === true) {
    extra.push(
      "【最终性】本次体检未发现硬伤且没有未完成补证；可把原 Build 和 auditReceiptId 交给 " +
        "zhuangji_finalize 复核价格与生成回执。未取得 finalId 前仍不得写“定稿/最终配置”。",
    );
  } else {
    extra.push(
      "【最终性】本次结果不可定稿：仍有硬伤、未核实字段或缺失价格。禁止写“定稿/最终配置/闭眼买/最稳”。",
    );
  }
  if (obs?.auditReceipt) {
    extra.push(`【体检回执】${obs.auditReceipt.receiptId}（${obs.auditReceipt.expiresAt} 前有效）`);
  }
  const withObs = extra.length > 0 ? `${text}\n\n${extra.join("\n")}` : text;
  const workflow = (
    value as { f1Workflow?: { workflowId: string; status: string } } | null
  )?.f1Workflow;
  return (
    `${withObs}\n\n【F1 工作流】${
      workflow ? `${workflow.workflowId} · ${workflow.status}` : "未绑定（独立 F3 体检）"
    }\n【体检版本】${PLUGIN_VERSION} · ` +
    "【参数来源】已校验归属的原文声明 + 规格回执（不随包型号库）"
  );
}

/** 工具工厂：`dataRoot` 由插件入口注入（`config.dataRoot ?? dshHomePath("zhuangji")`） */
export function createAuditTool(dataRoot: string) {
  return defineTool({
  name: "zhuangji_audit",
  description:
    "对一份装机配置单做确定性体检：找出硬伤（装不上/点不亮）、性能与兼容隐患，并如实登记信息缺失（缺什么就说什么，不猜测）。" +
    "本工具不查价格、不推荐渠道、不做品牌评分，也不使用随包型号库；" +
    "规格只来自配置单原文与本次会话签发的官网规格回执（specObservationReceiptIds）。" +
    "优先用 itemsText 传紧凑配置单（一行一件），也兼容完整 build 对象；返回 AuditReport。",
  parameters: {
    build: {
      type: "object",
      additionalProperties: true,
      description:
        "（可选）完整 Build JSON；与 itemsText 二选一。只需 items[]，每项最少 " +
        "{ category, rawText, declared }，其余字段可省略且不会因此丢检查。" +
        "优先用 itemsText，避免手写大段 JSON 出错。",
    },
    buildId: {
      type: "string",
      description:
        "（F1 推荐）zhuangji_build 返回的 Build ID。当前会话有 F1 工作流时，" +
        "服务端会直接读取生成快照并复检，不需要重新抄写完整 Build。",
    },
    itemsText: {
      type: "string",
      description:
        "（推荐）紧凑配置单：一行一件，格式 `品类 | 原文 | 字段=值; 字段=值`，第三段可省略。" +
        "品类：cpu/motherboard/gpu/memory/storage/psu/cooler/case/monitor/keyboard_mouse/fan/os/other。" +
        "第三段写原文已声明的规格，如 `socket=LGA1851`、`wattageW=650; efficiency=80Plus White`；" +
        "特殊键 quantity/partId/priceCents/bundleId 可直接写。价格单位是分，未知就省略。" +
        "示例：`cpu | Intel Core Ultra7 270K Plus 盒装 | socket=LGA1851`。",
    },
    specObservations: {
      type: "array",
      description:
        "已弃用，不再接受模型自报观测。请改用 zhuangji_verify_spec 抓页签发回执，" +
        "并把回执 ID 放入 specObservationReceiptIds。",
      items: { type: "object", additionalProperties: true },
    },
    specObservationReceiptIds: {
      type: "array",
      items: { type: "string" },
      description:
        "（推荐）zhuangji_verify_spec 签发的规格回执 ID。工具会重新读取回执、" +
        "检查有效期并把证据唯一绑定到当前配置项；不接受模型手写的 URL/authority/quote。",
    },
    f1WorkflowId: {
      type: "string",
      description:
        "zhuangji_build(planOnly=true) 返回的 F1 工作流 ID。" +
        "同一会话进入 F1 后会强制校验：只接受与该工作流绑定的生成 Build，手工拼装一律拒绝。",
    },
  },
  timeoutMs: 5_000,
  isConcurrencySafe: () => true,
  output: {
    schema: { type: "object", additionalProperties: true },
    render: (_args, value) => [{ type: "text", text: renderAuditValue(value) }],
  },
  execute: async (args, exec) => {
    const catalog = await getCatalog();
    // 平台知识表（T-1.7）：先加载它，再加载手工规则 —— 规则可在 check 里引用 platform.* 路径。
    // 加载失败会如实抛出（缺 boundary/sources → 不静默跳过，见 platform-table.ts）。
    const platformTable = await getPlatformTableForContext();
    // 手工知识规则（T-1.8）：派生规则 + 手工规则合并为同一份规则集。
    const manualRules = await getManualRules(platformTable);
      const now = new Date().toISOString();
      const sessionId = sessionIdOf(exec as unknown as ToolExecutionLike);
      const explicitWorkflowId =
        typeof args.f1WorkflowId === "string" && args.f1WorkflowId.trim() !== ""
          ? args.f1WorkflowId.trim()
          : null;
      const activeWorkflow =
        sessionId === null ? null : await readF1Workflow(dataRoot, sessionId, now);
      let rawBuild: unknown = args.build;
      if (rawBuild === undefined || rawBuild === null) {
        const buildId =
          typeof args.buildId === "string" && args.buildId.trim() !== ""
            ? args.buildId.trim()
            : null;
        if (buildId !== null) {
          if (activeWorkflow === null) {
            return {
              inputError: "buildId 只能用于当前会话的 F1 工作流；请改用 itemsText 做独立体检",
            } as unknown as Record<string, JsonValue>;
          }
          const snapshot = workflowBuildSnapshot(activeWorkflow, buildId);
          if (snapshot === null) {
            return {
              inputError:
                `当前 F1 工作流没有 ${buildId} 的生成快照；` +
                "请重新调用 zhuangji_build，或改用 itemsText/build 复检",
            } as unknown as Record<string, JsonValue>;
          }
          rawBuild = snapshot;
        }
      }
      if (rawBuild === undefined || rawBuild === null) {
        if (typeof args.itemsText === "string" && args.itemsText.trim() !== "") {
          const parsed = parseCompactBuild(args.itemsText, now);
          if (!parsed.ok) {
            return {
              inputError: "itemsText 解析失败",
              inputErrors: parsed.errors,
            } as unknown as Record<string, JsonValue>;
          }
          rawBuild = parsed.build;
        } else {
          return {
            inputError: "必须提供 build 或 itemsText",
          } as unknown as Record<string, JsonValue>;
        }
      }
    const ctx: ReportContext = {
      requirement: null,
      platformTable,
        now,
      catalog,
      rules: [...derivedRules, ...manualRules],
      evidence: [],
      pricing: [],
    };
    // 调用链（T-2.4 + T-2.5，全部转发 core，薄壳不含业务逻辑）：
    //   ① validateBuildInput  规范化 LLM 产出的 Build（缺字段/类型错如实记账）
    //   ② reconcileBuildTitles 用 rawText 校正 partId —— design/11 §5.1 的第 ② 步
    //      🚨 没有这一步，LLM 填的 partId=null 会让每一项都无法体检（实测 10/10 退化「问卖家」）
    const { build: normalized } = validateBuildInput(rawBuild, catalog, ctx.now);
    if (explicitWorkflowId !== null) {
      if (activeWorkflow === null || activeWorkflow.workflowId !== explicitWorkflowId) {
        return {
          rejected: true,
          reason:
            "f1WorkflowId 不存在、已过期或不属于当前会话；不能据此把手工配置当成 F1 生成结果。",
        } as unknown as Record<string, JsonValue>;
      }
    }
    if (activeWorkflow !== null) {
      if (normalized.origin.kind !== "generated") {
        return {
          rejected: true,
          reason:
            `当前会话已进入 F1 工作流 ${activeWorkflow.workflowId}，` +
            "体检只接受 zhuangji_build 生成并绑定该工作流的 Build。" +
            "手工 itemsText/build 不能作为 F1 定稿；请回到生成流程，或在新会话做独立的 F3 体检。",
        } as unknown as Record<string, JsonValue>;
      }
      const buildHash = buildContentHash(normalized);
      if (
        !workflowBindsBuild(activeWorkflow, normalized.id, buildHash)
      ) {
        return {
          rejected: true,
          reason:
            "该 Build 不在当前 F1 工作流的生成记录中（可能被手工改写或来自其他会话）；" +
            "请重新调用 zhuangji_build，不能拿手工拼装结果冒充生成结果。",
        } as unknown as Record<string, JsonValue>;
      }
    }
    if (normalized.origin.kind === "generated") {
      const receipt = await verifyGenerationReceipt(dataRoot, normalized, ctx.now);
      if (!receipt.ok) {
        return {
          rejected: true,
          reason: receipt.reason,
        } as unknown as Record<string, JsonValue>;
      }
    }
    const declaredEvidence =
      normalized.origin.kind === "generated"
        ? { build: normalized, issues: [] }
        : validateDeclaredEvidence(normalized);
    const { build: reconciled } = reconcileBuildTitles(declaredEvidence.build, catalog);
    const receiptResolution = await resolveSpecReceipts(
      dataRoot,
      reconciled,
      Array.isArray(args.specObservationReceiptIds)
        ? args.specObservationReceiptIds.filter(
            (value): value is string => typeof value === "string",
          )
        : undefined,
      ctx.now,
    );
    const legacySpecIssues =
      Array.isArray(args.specObservations) && args.specObservations.length > 0
        ? [
            {
              receiptId: "legacy-specObservations",
              reason:
                "自由填写的 specObservations 已停用，未进入判定链；请先调用 zhuangji_verify_spec 获取规格回执",
            },
          ]
        : [];
    ctx.specObservations = receiptResolution.observations;
    const report = auditBuild(reconciled, ctx);
    const researchTargets = buildResearchTargets(
      reconciled,
      receiptResolution.observations,
    );
    const readyForFinalize =
      report.violationGroups.hard.length === 0 && researchTargets.length === 0;
    const auditReceipt = await issueAuditReceipt(
      dataRoot,
      {
        build: normalized,
        buildHash: buildContentHash(normalized),
        hardCount: report.violationGroups.hard.length,
        riskCount: report.violationGroups.risk.length,
        researchTargetCount: researchTargets.length,
        specObservationCount: receiptResolution.observations.length,
        readyForFinalize,
        verdict: report.projection.conclusion.verdict,
      },
      ctx.now,
    );
    // AuditReport 是纯 JSON 结构（无 Map/Date），但 TS 无法从类型上证明它
    // 满足 Record<string, JsonValue> 的索引签名 —— 工具边界处做一次显式投影。
    return {
      ...(report as unknown as Record<string, JsonValue>),
      specObservationAccepted: receiptResolution.observations.length,
      specObservationAcceptedItems: [
        ...new Set(receiptResolution.observations.map((observation) => observation.itemIndex)),
      ],
      specObservationAcceptedFacts: receiptResolution.observations.map((observation) => ({
        itemIndex: observation.itemIndex,
        field: observation.field,
        authority: observation.authority,
        sourceId: observation.sourceId,
      })),
      specReceiptIssues: [...legacySpecIssues, ...receiptResolution.issues],
      declaredEvidenceIssues: declaredEvidence.issues as unknown as JsonValue,
      f1Workflow:
        activeWorkflow === null
          ? null
          : ({
              workflowId: activeWorkflow.workflowId,
              status: activeWorkflow.status,
            } as unknown as JsonValue),
      researchRequired: researchTargets.length > 0,
      readyForFinalize,
      auditReceipt: {
        receiptId: auditReceipt.receiptId,
        expiresAt: auditReceipt.expiresAt,
      } as unknown as JsonValue,
      nextAction:
        researchTargets.length > 0
          ? ("web_search_and_verify_spec" as unknown as JsonValue)
          : null,
      researchTargets: researchTargets as unknown as JsonValue,
    };
  },
  });
}
