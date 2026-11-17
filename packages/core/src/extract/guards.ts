/**
 * G1–G4 防静默重定向（T-2.2，依据 11 号抽取器规格与 [08 §3.5](../archive/08-权威分级与官方源策略.md) 实测）。
 *
 * 🚨 要防的失败模式：目标站对**不存在的型号路径**返回的不是 404，而是
 * **HTTP 200 + 重定向到错误页/系列页**。抽取器会拿到一个"看起来正常"的页面，
 * 把系列页或错误页当成规格页抽取，**得出错误结论且不自知**。这比 404 危险得多。
 *
 * 实测记录（2026-10-13 复核）：
 *  - `colorful.cn/service/<不存在路径>` → **200** + 跳转 `/Error/NotFound`（活例，已入测试）
 *  - `rog.asus.com.cn/.../tuf-gaming-b650e-plus-wifi/techspec/` → 现返回 **404**
 *    （archive/08 §3.5 记录时是 200 + 静默重定向到系列列表页 —— 站点行为会变，
 *     正说明这类防护不能靠"站点现在守规矩"来省）
 *
 * 四道防护（缺一不可，逐条独立判定，任一失败即拒绝抽取）：
 *  - G1 请求 URL 与最终 URL 必须一致（www./http→https 之外的任何变化都算静默重定向）
 *  - G2 页面正文必须包含目标型号名
 *  - G3 页面自报的型号名必须与目标**精确匹配**（归一化后相等；模糊匹配不算通过）
 *  - G4 抽取结果必须达到该品类的**字段完整性下限**（如主板至少 socket + 内存类型）
 *
 * 纯函数、无 IO：输入是 `web_fetch` 的返回值（含最终 URL）与抽取结果。
 */

import type { Category } from "../model/index.ts";

export type GuardId = "G1" | "G2" | "G3" | "G4";

export interface ExtractionGuardInput {
  /** 我们请求的 URL */
  requestUrl: string;
  /** 实际到达的最终 URL（web_fetch 会报告；与请求不一致即静默重定向） */
  finalUrl: string;
  /** 目标型号名（我们要抓的那个型号） */
  targetName: string;
  /** 页面正文（已转纯文本） */
  pageText: string;
  /** 页面自报的型号名（来自标题/规格表；抽不到则为 null） */
  declaredModel: string | null;
  /** 抽取出的结构化字段（供 G4；抽取失败为 null） */
  extracted: Record<string, unknown> | null;
  /** 品类（决定 G4 下限） */
  category: Category;
}

export interface GuardCheck {
  id: GuardId;
  passed: boolean;
  reason: string;
}

export interface ExtractionGuardResult {
  ok: boolean;
  /** 首个失败的防护（ok 时为 null） */
  failed: GuardId | null;
  /** 失败原因（可直接写入审计/日志） */
  reason: string;
  /** 逐条结果，供审计留痕 */
  checks: GuardCheck[];
}

/**
 * 品类 → G4 字段完整性下限。
 * 注意：这是**下限**（少于此数视为"没抓到规格页"），不是契约 §3.2 的完整 [req] 清单。
 */
const COMPLETENESS_FLOOR: Partial<Record<Category, string[]>> = {
  cpu: ["socket", "cores"],
  motherboard: ["socket", "memoryType"], // 11 号规格原文举例
  gpu: ["chipset", "vramGb"],
  memory: ["memoryType", "totalCapacityGb", "speedMts"],
  storage: ["interface", "capacityGb"],
  psu: ["wattageW"],
  cooler: ["type", "supportedSockets"],
  case: ["maxGpuLengthMm", "maxCoolerHeightMm"],
};

/** 归一化：小写、折叠空白、去商标符号与常见分隔符（用于 G2/G3 的比较） */
export function normalizeModelName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[™®©]/g, "")
    .replace(/[\s\u3000]+/g, " ")
    .replace(/\s*([+\-/])\s*/g, "$1")
    .trim();
}

/** URL 归一化：仅容忍 http→https 升级与 www. 前缀差异，其余任何变化都算重定向 */
function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const port =
      u.port === "" || u.port === (u.protocol === "https:" ? "443" : "80") ? "" : `:${u.port}`;
    const path = u.pathname.replace(/\/+$/, "") || "/";
    const query = u.search; // 合规 C1 下应为空；非空时也参与比较
    return `${host}${port}${path}${query}`;
  } catch {
    return null;
  }
}

function checkG1(input: ExtractionGuardInput): GuardCheck {
  const req = normalizeUrl(input.requestUrl);
  const fin = normalizeUrl(input.finalUrl);
  if (req === null || fin === null) {
    return {
      id: "G1",
      passed: false,
      reason: `URL 无法解析（请求：${input.requestUrl}／最终：${input.finalUrl}）`,
    };
  }
  if (req !== fin) {
    return {
      id: "G1",
      passed: false,
      reason: `检测到静默重定向：请求 ${req} → 最终 ${fin}，拒绝抽取（可能被导向系列列表页）`,
    };
  }
  return { id: "G1", passed: true, reason: "请求 URL 与最终 URL 一致" };
}

function checkG2(input: ExtractionGuardInput): GuardCheck {
  const text = normalizeModelName(input.pageText);
  const target = normalizeModelName(input.targetName);
  if (target.length === 0) return { id: "G2", passed: false, reason: "目标型号名为空" };
  if (!text.includes(target)) {
    return { id: "G2", passed: false, reason: `页面正文未包含目标型号名「${input.targetName}」` };
  }
  return { id: "G2", passed: true, reason: "页面包含目标型号名" };
}

function checkG3(input: ExtractionGuardInput): GuardCheck {
  if (input.declaredModel === null || input.declaredModel.trim() === "") {
    return { id: "G3", passed: false, reason: "页面未自报型号名，无法核对" };
  }
  const declared = normalizeModelName(input.declaredModel);
  const target = normalizeModelName(input.targetName);
  if (declared !== target) {
    return {
      id: "G3",
      passed: false,
      reason: `页面自报型号「${input.declaredModel}」与目标「${input.targetName}」不一致（模糊匹配不算通过）`,
    };
  }
  return { id: "G3", passed: true, reason: "页面自报型号与目标精确一致" };
}

function checkG4(input: ExtractionGuardInput): GuardCheck {
  const floor = COMPLETENESS_FLOOR[input.category];
  if (!floor || floor.length === 0) {
    return { id: "G4", passed: true, reason: `品类 ${input.category} 无下限要求` };
  }
  if (input.extracted === null) {
    return { id: "G4", passed: false, reason: "抽取结果为空，达不到字段完整性下限" };
  }
  const missing = floor.filter((f) => {
    const v = input.extracted?.[f];
    return v === null || v === undefined || (Array.isArray(v) && v.length === 0);
  });
  if (missing.length > 0) {
    return {
      id: "G4",
      passed: false,
      reason: `抽取结果缺关键字段（${missing.join("、")}），未达 ${input.category} 的完整性下限，视为未抓到规格页`,
    };
  }
  return { id: "G4", passed: true, reason: `字段完整性下限满足（${floor.join("、")}）` };
}

/** 依次执行 G1→G4；任一失败即返回（不继续后续检查，失败原因写清是哪一道） */
export function runExtractionGuards(input: ExtractionGuardInput): ExtractionGuardResult {
  const checks: GuardCheck[] = [];
  for (const check of [checkG1, checkG2, checkG3, checkG4]) {
    const r = check(input);
    checks.push(r);
    if (!r.passed) return { ok: false, failed: r.id, reason: r.reason, checks };
  }
  return { ok: true, failed: null, reason: "四道防护全部通过", checks };
}
