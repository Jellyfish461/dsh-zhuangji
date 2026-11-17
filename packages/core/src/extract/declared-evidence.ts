/**
 * `declared` 原文归属校验。
 *
 * `declared` 的契约语义是「配置单原文里已经写明」，不是「模型查过/记得」。
 * 因此在进入匹配与规则引擎之前，每个字段值都必须能在该条 `rawText` 中定位。
 * 无法定位的值直接剔除并返回原因；确定性标题抽取之后仍可补回能从原文证明的字段。
 */

import type { Build, BuildItem } from "../model/index.ts";
import {
  canonicalizeSpecValue,
  sourceQuoteContainsValue,
} from "../catalog/spec-observations.ts";

export interface DeclaredEvidenceIssue {
  itemIndex: number;
  category: BuildItem["category"];
  field: string;
  value: string | number | boolean | string[] | number[];
  reason: string;
}

export interface DeclaredEvidenceValidation {
  build: Build;
  issues: DeclaredEvidenceIssue[];
}

/**
 * 过滤无法从 `rawText` 证明的声明值。
 *
 * 这里只做“归属证明”，不提升权威等级：通过校验的值仍由 `resolveParts`
 * 标为 `unknown`，H 级结论仍会按契约降级。
 */
export function validateDeclaredEvidence(build: Build): DeclaredEvidenceValidation {
  const issues: DeclaredEvidenceIssue[] = [];
  const items = build.items.map((item, itemIndex) => {
    if (item.declared === undefined) return item;

    const kept: NonNullable<BuildItem["declared"]> = {};
    for (const [field, value] of Object.entries(item.declared)) {
      const canonical = canonicalizeSpecValue(field, value);
      if (!canonical.ok) {
        issues.push({
          itemIndex,
          category: item.category,
          field,
          value,
          reason: canonical.reason,
        });
        continue;
      }
      if (sourceQuoteContainsValue(field, canonical.value, item.rawText)) {
        kept[field] = canonical.value;
        continue;
      }
      issues.push({
        itemIndex,
        category: item.category,
        field,
        value,
        reason: `字段 ${field} 的值 ${JSON.stringify(value)} 未出现在本条原文中；声明值必须能在 rawText 中定位`,
      });
    }

    if (Object.keys(kept).length === 0) {
      const { declared: _discarded, ...withoutDeclared } = item;
      return withoutDeclared;
    }
    return { ...item, declared: kept };
  });

  return {
    build: { ...build, items },
    issues,
  };
}
