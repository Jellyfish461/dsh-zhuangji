/**
 * 运行期不再随包型号库（2026-11-16 决策）。
 *
 * 插件只保留一个空的 Catalog 形状，让 core 的 `resolveParts` 走
 * 「可定位 declared + 规格回执 → 瞬时 Part」路径；所有具体规格必须来自
 * 配置单原文或本次会话由 `zhuangji_verify_spec` 抓页签发的规格回执。
 *
 * 这样做的原因：随包 SKU 库会过期、会误配，并且一旦误配就会用库里的错误规格
 * 覆盖用户原文，产生「MATX 主板被判成 ATX」这类假硬伤。
 */

import type { Catalog } from "core";

const EMPTY_CATALOG: Catalog = {
  version: "no-bundled-catalog",
  updatedAt: "2026-11-16T00:00:00+08:00",
  parts: [],
  byVariantKey: new Map(),
  byId: new Map(),
};

export function getCatalog(): Promise<Catalog> {
  return Promise.resolve(EMPTY_CATALOG);
}
