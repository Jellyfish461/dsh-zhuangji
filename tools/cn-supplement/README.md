# tools/cn-supplement —— 中国型号补充（T-1.3）

**用途**：补充 OpenDB 未覆盖的国内主流型号。`node tools/build-catalog.mjs` 会把本目录
`<品类>.json`（Part 对象数组）合并产出 `packages/core/data/catalog/_cn-supplement.json`。

## 现状盘点（2026-10，OpenDB main 快照）

OpenDB 已覆盖大量国产品牌（七彩虹/铭瑄/影驰/金百达/朗科/光威/宇瞻/爱国者/先马/鑫谷/乔思伯/
超频三/九州风神/利民等），各品类"≥5 个国内常见型号"的验收**已由 OpenDB 构建满足**（除 CPU）。

本目录只需补真缺口：

| 缺口 | 状态 |
|---|---|
| 国产 CPU（龙芯/兆芯，OpenDB 为 0 条） | ⬜ 待采集 |
| 致态主流 SSD（TiPlus7100/TiPro9000，现库仅 1 条） | ⬜ 待采集 |
| 航嘉电源（OpenDB 无 Huntkey） | ✅ psu.json 3 条 |
| 长城电源（OpenDB 无 Great Wall） | ✅ psu.json 内 1 条 |
| OpenDB 已有厂商的 tdpRatingW/radiatorSupport 补值（design/13 Q1） | ⬜ 需逐型号官网核实，另行决策 |

## 采集规则（铁律）

1. **来源**：ZOL 产品库详情页（`detail.zol.com.cn/<品类>/index<N>.shtml`），URL **禁止含 `?` 或 `=`**（合规 C1）
2. **型号自证**：以详情页自报的产品名为准，**不得采信列表页的品牌归属**（列表乱码多次错配，实测"长城GX650"实为航嘉）
3. **不猜**：页面上乱码/缺失的参数一律 `null`（[req] 缺失会让构建失败，这是刻意的）
4. **等级标注**：ZOL = `grade: "E2"`、`authority: "S3-aggregator"`（契约 §5.4）
5. **fetchedAt 必填**：采集时间，ISO 8601 带时区
6. **variantKey 按 §2.2**：与 OpenDB 条目撞键时**丢弃补充条目**（S2 > S3，权威优先），构建日志记录

## 文件格式

`<品类>.json` = Part 对象数组（完整契约形状，含 sources/specs），字段以
`docs/PROJECT.md` §5 的字段规则为准。
