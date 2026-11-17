/**
 * @zhuangji/core 公开出口（MVP-0）。
 * core 零 DSH 依赖、零 npm 运行时依赖 —— 可用 vitest 独立测试，形态无关。
 */

export * from "./model/index.ts";
export * from "./money.ts";
export * from "./platform-table.ts";
export * from "./catalog/index.ts";
export * from "./catalog/spec-observations.ts";
export * from "./catalog/spec-page.ts";
export * from "./rules/index.ts";
export * from "./report/index.ts";
export * from "./extract/guards.ts";
export * from "./extract/validate-build.ts";
export * from "./extract/declared-evidence.ts";
export * from "./extract/research-plan.ts";
export * from "./extract/compact-build.ts";
export * from "./extract/match.ts";
export * from "./extract/reconcile.ts";
export * from "./generate/index.ts";
