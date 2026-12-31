import type { InputIssue } from "../model/index.ts";
import { isCoreCategory } from "./internal.ts";

const USAGES = new Set([
  "gaming",
  "esports",
  "videoEditing",
  "threeD",
  "coding",
  "aiInference",
  "office",
  "streaming",
]);
const REQUIREMENT_FIELDS = new Set([
  "budgetCents",
  "budgetFlexibility",
  "usageWeights",
  "targetResolution",
  "targetRefreshHz",
  "software",
  "reuseCategories",
  "upgradeIntent",
  "timeWindow",
  "constraints",
]);
const CONSTRAINT_FIELDS = new Set([
  "silent",
  "sizeLimit",
  "colorTheme",
  "rgbEcosystem",
  "needWifi",
  "acceptUsed",
  "brandAvoid",
  "region",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addRequirementIssue(
  issues: InputIssue[],
  path: string,
  code: InputIssue["code"],
  message: string,
): void {
  issues.push({ path, code, message });
}

export function requirementInputIssues(raw: unknown): InputIssue[] {
  if (raw === undefined || raw === null) return [];
  if (!isRecord(raw)) {
    return [{ path: "requirement", code: "type", message: "requirement 必须是对象" }];
  }
  const issues: InputIssue[] = [];
  for (const field of Object.keys(raw)) {
    if (!REQUIREMENT_FIELDS.has(field)) {
      addRequirementIssue(
        issues,
        `requirement.${field}`,
        "field",
        `未知字段 ${field}；允许字段：${[...REQUIREMENT_FIELDS].join(", ")}`,
      );
    }
  }
  if (
    raw.budgetCents !== undefined &&
    raw.budgetCents !== null &&
    (typeof raw.budgetCents !== "number" ||
      !Number.isInteger(raw.budgetCents) ||
      raw.budgetCents <= 0)
  ) {
    addRequirementIssue(
      issues,
      "requirement.budgetCents",
      "amount",
      "budgetCents 必须是正整数「分」；未知请省略或使用 null。",
    );
  }
  if (
    raw.budgetFlexibility !== undefined &&
    raw.budgetFlexibility !== null &&
    (typeof raw.budgetFlexibility !== "string" ||
      !["hard", "flexible10", "flexible20", "unlimited"].includes(
        raw.budgetFlexibility,
      ))
  ) {
    addRequirementIssue(
      issues,
      "requirement.budgetFlexibility",
      "enum",
      "budgetFlexibility 只能是 hard / flexible10 / flexible20 / unlimited。",
    );
  }
  if (
    raw.usageWeights !== undefined &&
    raw.usageWeights !== null
  ) {
    if (!isRecord(raw.usageWeights)) {
      addRequirementIssue(
        issues,
        "requirement.usageWeights",
        "field",
        "usageWeights 必须是对象。",
      );
    } else {
      for (const [usage, weight] of Object.entries(raw.usageWeights)) {
        if (!USAGES.has(usage)) {
          addRequirementIssue(
            issues,
            `requirement.usageWeights.${usage}`,
            "enum",
            `未知用途 ${JSON.stringify(usage)}。`,
          );
          continue;
        }
        if (
          typeof weight !== "number" ||
          !Number.isFinite(weight) ||
          weight <= 0
        ) {
          addRequirementIssue(
            issues,
            `requirement.usageWeights.${usage}`,
            "field",
            "用途权重必须是大于 0 的有限数字。",
          );
        }
      }
    }
  }
  if (
    raw.targetResolution !== undefined &&
    raw.targetResolution !== null &&
    (typeof raw.targetResolution !== "string" ||
      !["1080p", "1440p", "4K", "unspecified"].includes(raw.targetResolution))
  ) {
    addRequirementIssue(
      issues,
      "requirement.targetResolution",
      "enum",
      "targetResolution 只能是 1080p / 1440p / 4K / unspecified。",
    );
  }
  if (
    raw.targetRefreshHz !== undefined &&
    raw.targetRefreshHz !== null &&
    (typeof raw.targetRefreshHz !== "number" ||
      !Number.isFinite(raw.targetRefreshHz) ||
      raw.targetRefreshHz <= 0)
  ) {
    addRequirementIssue(
      issues,
      "requirement.targetRefreshHz",
      "range",
      "targetRefreshHz 必须是大于 0 的有限数字或 null。",
    );
  }
  if (
    raw.software !== undefined &&
    (!Array.isArray(raw.software) ||
      !raw.software.every((entry) => typeof entry === "string"))
  ) {
    addRequirementIssue(
      issues,
      "requirement.software",
      "field",
      "software 必须是字符串数组。",
    );
  }
  if (raw.reuseCategories !== undefined) {
    if (!Array.isArray(raw.reuseCategories)) {
      addRequirementIssue(
        issues,
        "requirement.reuseCategories",
        "field",
        "reuseCategories 必须是八大件品类数组。",
      );
    } else {
      for (const category of raw.reuseCategories) {
        if (!isCoreCategory(category)) {
          addRequirementIssue(
            issues,
            "requirement.reuseCategories",
            "enum",
            `未知或不可复用的品类 ${JSON.stringify(category)}。`,
          );
        }
      }
    }
  }
  for (const [field, allowed] of [
    ["upgradeIntent", ["oneShot", "leaveHeadroom"]],
    ["timeWindow", ["buyNow", "canWait", "urgent"]],
  ] as const) {
    const value = raw[field];
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== "string" ||
        !(allowed as readonly string[]).includes(value))
    ) {
      addRequirementIssue(
        issues,
        `requirement.${field}`,
        "enum",
        `${field} 的值 ${JSON.stringify(value)} 非法。`,
      );
    }
  }
  if (raw.constraints !== undefined) {
    if (!isRecord(raw.constraints)) {
      addRequirementIssue(
        issues,
        "requirement.constraints",
        "type",
        "constraints 必须是对象。",
      );
    } else {
      for (const field of Object.keys(raw.constraints)) {
        if (!CONSTRAINT_FIELDS.has(field)) {
          addRequirementIssue(
            issues,
            `requirement.constraints.${field}`,
            "field",
            `未知字段 ${field}；允许字段：${[...CONSTRAINT_FIELDS].join(", ")}`,
          );
        }
      }
      const constraints = raw.constraints;
      for (const field of ["silent", "needWifi", "acceptUsed"] as const) {
        if (
          constraints[field] !== undefined &&
          typeof constraints[field] !== "boolean"
        ) {
          addRequirementIssue(
            issues,
            `requirement.constraints.${field}`,
            "type",
            `${field} 必须是布尔值。`,
          );
        }
      }
      for (const [field, allowed] of [
        ["sizeLimit", ["none", "matx", "itx"]],
        ["colorTheme", ["any", "white", "black"]],
      ] as const) {
        const value = constraints[field];
        if (
          value !== undefined &&
          value !== null &&
          (typeof value !== "string" ||
            !(allowed as readonly string[]).includes(value))
        ) {
          addRequirementIssue(
            issues,
            `requirement.constraints.${field}`,
            "enum",
            `${field} 的值 ${JSON.stringify(value)} 非法。`,
          );
        }
      }
      if (
        constraints.rgbEcosystem !== undefined &&
        constraints.rgbEcosystem !== null &&
        typeof constraints.rgbEcosystem !== "string"
      ) {
        addRequirementIssue(
          issues,
          "requirement.constraints.rgbEcosystem",
          "type",
          "rgbEcosystem 必须是字符串、null 或省略。",
        );
      }
      if (
        constraints.brandAvoid !== undefined &&
        (!Array.isArray(constraints.brandAvoid) ||
          !constraints.brandAvoid.every((entry) => typeof entry === "string"))
      ) {
        addRequirementIssue(
          issues,
          "requirement.constraints.brandAvoid",
          "field",
          "brandAvoid 必须是字符串数组。",
        );
      }
      if (
        constraints.region !== undefined &&
        (typeof constraints.region !== "string" ||
          constraints.region.trim() === "")
      ) {
        addRequirementIssue(
          issues,
          "requirement.constraints.region",
          "field",
          "region 必须是非空字符串。",
        );
      }
    }
  }
  return issues;
}
