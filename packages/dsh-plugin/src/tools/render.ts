import type { ToolConclusion } from "core";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function renderToolOutput(label: string, value: unknown) {
  const output = isRecord(value) ? value : {};
  const conclusion = isRecord(output.conclusion)
    ? (output.conclusion as unknown as ToolConclusion)
    : null;
  const lines: string[] = [];
  if (conclusion !== null) {
    lines.push(`【${label}】${conclusion.verdict}`);
    if (conclusion.keyPoints.length > 0) {
      lines.push("【关键点】", ...conclusion.keyPoints.map((point) => `- ${point}`));
    }
    if (conclusion.risks.length > 0) {
      lines.push("【风险】", ...conclusion.risks.map((risk) => `- ${risk}`));
    }
    if (conclusion.nextActions.length > 0) {
      lines.push(
        "【下一步】",
        ...conclusion.nextActions.map((action) => `- ${action}`),
      );
    }
  } else {
    lines.push(`【${label}】未返回结论层。`);
  }

  const inputErrors = Array.isArray(output.inputErrors) ? output.inputErrors : [];
  if (inputErrors.length > 0) {
    lines.push(
      `【输入错误】共 ${inputErrors.length} 项`,
      ...inputErrors.slice(0, 12).map((raw) => {
        const error = isRecord(raw) ? raw : {};
        return `- ${String(error.path ?? "(root)")} [${String(
          error.code ?? "error",
        )}]：${String(error.message ?? "未知错误")}`;
      }),
    );
  }

  const gaps = Array.isArray(output.gaps) ? output.gaps : [];
  if (gaps.length > 0) {
    lines.push(
      `【缺口】共 ${gaps.length} 项`,
      ...gaps.slice(0, 12).map((raw) => {
        const gap = isRecord(raw) ? raw : {};
        const side = typeof gap.side === "string" ? `${gap.side} 侧 ` : "";
        return `- ${side}[${String(gap.kind ?? "gap")}] ${String(
          gap.description ?? "",
        )}`;
      }),
    );
  }

  lines.push("", "【完整结构化结果】", JSON.stringify(value, null, 2));
  return [{ type: "text" as const, text: lines.join("\n") }];
}
