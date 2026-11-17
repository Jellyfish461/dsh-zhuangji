/**
 * zhuangji_research_plan：把多套配置的硬字段缺口合并成可执行官网核查清单。
 *
 * 该工具不联网、不产生事实；它只告诉模型“哪些唯一部件还必须由官方规格页补证”，
 * 避免把参数核实工作推回给用户，也避免同型号在 15 套配置里重复搜索。
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  buildResearchTargets,
  inferSpecAuthority,
  parseCompactBuild,
  reconcileBuildTitles,
  validateBuildInput,
  validateDeclaredEvidence,
  type ResearchTarget,
} from "core";

import { getCatalog } from "../catalog-loader.ts";
import { renderToolOutput } from "../page-fetch.ts";

interface WebSearchLike {
  execute: (args: unknown, exec: unknown) => unknown;
  output?: {
    render?: (args: unknown, value: unknown) => unknown;
  };
}

interface SearchSource {
  title: string;
  url: string;
  snippet: string;
  authority: string;
}

interface PlannedTarget extends ResearchTarget {
  buildIndexes: number[];
  buildLabels: string[];
  risk: "high" | "medium" | "low";
  priority: number;
}

const FIELD_RISK: Record<string, number> = {
  socket: 10,
  formFactor: 8,
  memoryType: 7,
  memorySlots: 6,
  m2Slots: 5,
  tdpW: 7,
  pl2W: 4,
  memoryTypes: 7,
  hasIgpu: 6,
  lengthMm: 10,
  thicknessSlots: 8,
  powerConnectors: 9,
  kitCount: 5,
  perStickGb: 5,
  interface: 6,
  capacityGb: 4,
  wattageW: 10,
  connectors: 9,
  type: 8,
  supportedSockets: 8,
  tdpRatingW: 7,
  supportedFormFactors: 7,
  maxGpuLengthMm: 10,
  maxCoolerHeightMm: 8,
  radiatorSupport: 6,
  heightMm: 7,
  radiatorSizeMm: 6,
};

function targetPriority(target: ResearchTarget): number {
  const fieldScore = target.missingFields.reduce(
    (sum, field) => sum + (FIELD_RISK[field] ?? 3),
    0,
  );
  const categoryBonus = target.category === "gpu" || target.category === "case" ? 4 : 0;
  return fieldScore + categoryBonus;
}

function riskLevel(priority: number): PlannedTarget["risk"] {
  if (priority >= 24) return "high";
  if (priority >= 14) return "medium";
  return "low";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compact(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function parseSearchSources(text: string): SearchSource[] {
  const sources: SearchSource[] = [];
  const pattern =
    /^- \[([^\]]+)\]\((https?:\/\/[^)]+)\)(?:\s+—\s+([\s\S]*?))?(?=\n- \[|\n\n|$)/gm;
  for (const match of text.matchAll(pattern)) {
    const url = match[2];
    let authority: string;
    try {
      authority = inferSpecAuthority(new URL(url));
    } catch {
      continue;
    }
    sources.push({
      title: match[1].trim(),
      url,
      snippet: (match[3] ?? "").replace(/\s+/g, " ").trim().slice(0, 500),
      authority,
    });
  }
  return sources;
}

function renderResearchPlan(value: unknown): string {
  const data = isRecord(value) ? value : null;
  if (!data) return "核查计划返回异常。";
  if (typeof data.inputError === "string") {
    return `核查计划未生成：${data.inputError}`;
  }
  const targets = Array.isArray(data.targets) ? data.targets : [];
  if (targets.length === 0) {
    return "【结论】当前硬字段已由规格回执覆盖，无需新增官网核查。";
  }
  const mode = data.mode === "deep" ? "深度核查" : "表面核查";
  const totalTargets = Number(data.totalTargets ?? targets.length);
  const omittedTargets = Number(data.omittedTargets ?? 0);
  const coveredBuildCount = Number(data.coveredBuildCount ?? data.buildCount ?? 0);
  const lines = [
    `【结论】${mode}：${coveredBuildCount} 套配置中先处理 ${targets.length}/${totalTargets} 个唯一部件` +
      `${omittedTargets > 0 ? `，另有 ${omittedTargets} 个未进入本轮` : ""}。`,
    "必须先执行联网核查；只有搜索和抓页都失败后，才能把剩余字段交给用户。",
  ];
  if (data.needsBuildSelection === true) {
    lines.push(
      "【范围】配置套数较多，本轮不是“一次查完”。先让用户选择 1–3 套深查；" +
        "其余只做表面信息总览，不能承诺全部官网核实。",
    );
  }
  lines.push("", "【核查任务】");
  targets.forEach((target, index) => {
    if (!isRecord(target)) return;
    lines.push(
      `  ${index + 1}. [${String(target.risk ?? "medium")}/${String(
        target.priority ?? 0,
      )}] [${String(target.category)}] ${String(target.targetRawText)}` +
        (Array.isArray(target.buildLabels) && target.buildLabels.length > 0
          ? `（${target.buildLabels.join("、")}）`
          : ""),
      `     缺口：${Array.isArray(target.missingFields) ? target.missingFields.join("、") : ""}`,
      `     搜索：${String(target.query)}`,
    );
  });
  lines.push(
    "",
    "【下一步】",
    "  1. 本工具已执行一轮 web_search；从下方 S1/S2 来源中选单型号官方页；",
    "  2. 打开单型号内容页后调用 zhuangji_verify_spec；",
    "  3. 收集回执 ID，按 A/B 或各套配置重新调用 audit/compare。",
  );
  const search = isRecord(data.search) ? data.search : null;
  const sources = Array.isArray(search?.sources) ? search.sources : [];
  if (search?.available !== true) {
    lines.push(
      "",
      "【搜索能力】当前会话没有可用 web_search；只能请用户提供链接，或切换到启用搜索的会话。",
    );
  } else if (sources.length === 0) {
    lines.push("", "【联网搜索】已执行，但没有返回可解析来源。");
  } else {
    lines.push("", `【联网搜索】已返回 ${sources.length} 个来源（按权威等级排序）：`);
    sources.forEach((source, index) => {
      if (!isRecord(source)) return;
      lines.push(
        `  ${index + 1}. ${String(source.authority)} · [${String(source.title)}](${String(
          source.url,
        )})`,
      );
      if (typeof source.snippet === "string" && source.snippet !== "") {
        lines.push(`     ${source.snippet}`);
      }
    });
  }
  if (Array.isArray(search?.failures) && search.failures.length > 0) {
    lines.push("  搜索失败 query：");
    for (const failure of search.failures) lines.push(`  - ${String(failure)}`);
  }
  return lines.join("\n");
}

export function createResearchPlanTool(ctx: Context) {
  return defineTool({
    name: "zhuangji_research_plan",
    description:
      "把多套配置单的硬字段缺口合并为去重后的联网核查任务。" +
      "本工具会执行一轮 DSH web_search，返回可用来源；不直接产生规格事实。" +
      "模型随后从单型号官网页调用 zhuangji_verify_spec 签回执。",
    parameters: {
      builds: {
        type: "array",
        required: true,
        items: { type: "object", additionalProperties: true },
        description:
          "配置单数组：[{label, itemsText}]。itemsText 格式与 zhuangji_audit 相同。",
      },
      depth: {
        type: "string",
        enum: ["surface", "deep"],
        description:
          "surface=表面体检，每件只查最关键的 3 个硬字段；deep=完整核查。默认 surface。",
      },
      maxTargets: {
        type: "number",
        description: "本轮最多返回多少个唯一部件；默认 surface=6、deep=12，上限 12。",
      },
      focusBuildIndexes: {
        type: "array",
        items: { type: "number" },
        description:
          "只深查指定配置（1-based 序号，最多 3 套）。用户还没选时不要猜，先返回表面计划。",
      },
    },
    timeoutMs: 120_000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderResearchPlan(value) }],
    },
    execute: async (args, exec) => {
      const fail = (reason: string): Record<string, JsonValue> => ({
        inputError: reason,
      });
      if (!Array.isArray(args.builds) || args.builds.length === 0) {
        return fail("builds 至少需要一套配置");
      }
      if (args.builds.length > 50) return fail("一次最多处理 50 套配置");
      const catalog = await getCatalog();
      const now = new Date().toISOString();
      const parsedBuilds: Array<{
        index: number;
        label: string;
        targets: ResearchTarget[];
      }> = [];
      for (const [index, raw] of args.builds.entries()) {
        if (!isRecord(raw) || typeof raw.itemsText !== "string" || raw.itemsText.trim() === "") {
          return fail(`第 ${index + 1} 套缺少 itemsText`);
        }
        const parsed = parseCompactBuild(raw.itemsText, now);
        if (!parsed.ok) {
          return {
            inputError: `第 ${index + 1} 套配置解析失败`,
            inputErrors: parsed.errors as unknown as JsonValue,
          };
        }
        const normalized = validateBuildInput(parsed.build, catalog, now).build;
        const declared = validateDeclaredEvidence(normalized).build;
        const build = reconcileBuildTitles(declared, catalog).build;
        parsedBuilds.push({
          index: index + 1,
          label:
            typeof raw.label === "string" && raw.label.trim() !== ""
              ? raw.label.trim()
              : `配置 ${index + 1}`,
          targets: buildResearchTargets(build),
        });
      }
      let focus: Set<number> | null = null;
      if (Array.isArray(args.focusBuildIndexes) && args.focusBuildIndexes.length > 0) {
        const indexes = [...new Set(args.focusBuildIndexes)];
        if (indexes.length > 3) {
          return fail("focusBuildIndexes 一次最多选择 3 套配置");
        }
        if (
          indexes.some(
            (index) =>
              !Number.isInteger(index) || index < 1 || index > parsedBuilds.length,
          )
        ) {
          return fail(`focusBuildIndexes 必须在 1–${parsedBuilds.length} 之间`);
        }
        focus = new Set(indexes);
      }
      const mode: "surface" | "deep" =
        focus !== null || args.depth === "deep" ? "deep" : "surface";
      const coveredBuilds =
        focus === null ? parsedBuilds : parsedBuilds.filter((build) => focus!.has(build.index));
      const unique = new Map<string, PlannedTarget>();
      for (const build of coveredBuilds) {
        for (const target of build.targets) {
          const key = `${target.category}:${compact(target.targetRawText)}`;
          const priority = targetPriority(target);
          const existing = unique.get(key);
          if (existing) {
            if (!existing.buildIndexes.includes(build.index)) {
              existing.buildIndexes.push(build.index);
              existing.buildLabels.push(build.label);
            }
            continue;
          }
          unique.set(key, {
            ...target,
            buildIndexes: [build.index],
            buildLabels: [build.label],
            risk: riskLevel(priority),
            priority,
          });
        }
      }
      let targets = [...unique.values()];
      if (mode === "surface") {
        targets = targets.map((target) => {
          const ordered = target.missingFields
            .map((field, index) => ({
              field,
              label: target.fieldLabels[index] ?? field,
              score: FIELD_RISK[field] ?? 3,
            }))
            .sort((left, right) => right.score - left.score);
          const top = ordered.slice(0, 3);
          return {
            ...target,
            missingFields: top.map((entry) => entry.field),
            fieldLabels: top.map((entry) => entry.label),
            query: `${target.modelHint} 官方规格 ${top
              .map((entry) => entry.label)
              .join(" ")}`,
          };
        });
      }
      targets.sort(
        (left, right) =>
          right.priority - left.priority ||
          left.category.localeCompare(right.category) ||
          left.targetRawText.localeCompare(right.targetRawText),
      );
      const totalTargets = targets.length;
      const defaultMax = mode === "deep" ? 12 : 6;
      const requestedMax =
        typeof args.maxTargets === "number" && Number.isFinite(args.maxTargets)
          ? Math.trunc(args.maxTargets)
          : defaultMax;
      const maxTargets = Math.max(1, Math.min(12, requestedMax));
      const selectedTargets = targets.slice(0, maxTargets);
      const webSearch = ctx.tools.get(
        "web_search",
        exec.agent as never,
      ) as WebSearchLike | undefined;
      const search = {
        available: webSearch !== undefined,
        queries: selectedTargets.map((target) => target.query),
        sources: [] as SearchSource[],
        failures: [] as string[],
      };
      if (webSearch) {
        const queries = search.queries;
        const batches: string[][] = [];
        for (let index = 0; index < queries.length; index += 6) {
          batches.push(queries.slice(index, index + 6));
        }
        const results: SearchSource[][] = [];
        for (let index = 0; index < batches.length; index += 4) {
          const group = batches.slice(index, index + 4);
          const settled = await Promise.all(
            group.map(async (queryBatch) => {
              try {
                const value = await webSearch.execute({ queries: queryBatch }, exec);
                return parseSearchSources(
                  renderToolOutput(webSearch, { queries: queryBatch }, value),
                );
              } catch (error) {
                search.failures.push(
                  `${queryBatch.join(" | ")}: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
                return [];
              }
            }),
          );
          results.push(...settled);
        }
        const deduped = new Map<string, SearchSource>();
        for (const source of results.flat()) {
          if (!deduped.has(source.url)) deduped.set(source.url, source);
        }
        const rank: Record<string, number> = {
          "S1-official": 3,
          "S2-curated": 2,
          "S3-aggregator": 1,
          unknown: 0,
        };
        search.sources = [...deduped.values()]
          .sort(
            (left, right) =>
              (rank[right.authority] ?? 0) - (rank[left.authority] ?? 0) ||
              left.title.localeCompare(right.title),
          )
          .slice(0, 80);
      }
      return {
        buildCount: parsedBuilds.length,
        coveredBuildCount: coveredBuilds.length,
        coveredBuildIndexes: coveredBuilds.map((build) => build.index),
        mode,
        needsBuildSelection: parsedBuilds.length > 3 && focus === null,
        totalTargets,
        omittedTargets: totalTargets - selectedTargets.length,
        targets: selectedTargets as unknown as JsonValue,
        search: search as unknown as JsonValue,
      };
    },
  });
}
