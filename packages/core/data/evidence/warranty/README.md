# data/evidence/warranty —— 售后政策证据（T-1.6，EvidenceKind = "warrantyPolicy"）

每文件一条 `EvidenceRecord`（契约 design/10 §6.1），文件名 = 品牌品牌键。

## 约定（需方案负责人复核的两点）

1. **`subjectPartId` 用 `brand:{品牌键}`**：保修政策是品牌级而非 SKU 级知识，
   契约的 `EvidenceRecord.subjectPartId` 类型是 string，品牌级主体以 `brand:` 前缀区分。
2. **置信度标定**：条款结构完整 = `high`；部分乱码/通用条款 = `medium`；仅联系方式 = `low`。
   消费端（M5 套路规则库）只应把 `high`/`medium` 用于「保修口径」类判定，`low` 仅作线索。

## 覆盖现状（2026-10-13）

| 品牌 | 站点 | 状态 | 置信度 |
|---|---|---|---|
| 七彩虹 | colorful.cn/service/bxtl | ✅ 条款完整 | high |
| 雷神 | thunderobot.com/article/591 | ✅ 条款完整（整机商） | high |
| 同方/软通华方 | isshuafang.com 服务政策 | ✅ 保修矩阵完整（品牌整机） | high |
| 铭瑄 | maxsun.com.cn/xiaoshou/lianbao | ✅ 部分解码（GBK 乱码） | medium |
| 利民 | thermalright.com.cn/warranty | ✅ 通用条款（年限指向产品手册） | medium |
| 先马 | sama.cn/shouhouzhengce | ⚠️ 仅联系方式 | low |

## 采集受阻的品牌（待后续补采）

| 品牌 | 阻塞原因 |
|---|---|
| 攀升（ipason） | 官网保修页为 JS 渲染 SPA，静态 HTML 无正文 |
| 机械师 | 403 反爬 |
| 华擎 | Incapsula 防爬拦截 |
| 微星 | 条款在登录墙后（account.msi.cn 保修书） |
| 航嘉/长城 | 官网 TLS 证书过期 |
| 九州风神 | 保修页 URL 带 `?id=`（合规 C1：目标站 URL 禁 `?`/`=`） |
| 影驰/盈通/昂达/神舟/索泰/Corsair CN | 连接超时 / DNS 失败 / 证书错误 |

> 采集规则：URL 禁 `?`/`=`（合规 C1）；以页面自报品牌为准；乱码参数不猜；
> `fetchedAt` 必填。与 `tools/cn-supplement/README.md` 的纪律一致。
