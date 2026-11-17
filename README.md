# 装机辅助（dsh-plugin-zhuangji）

帮不懂硬件的人**快速**定下一台电脑的配置：把一份配置单变成一份**有依据的体检报告**，而不是让你自己去比参数、担心装不上、怕被整机商坑。

这是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件，
采用 TypeScript monorepo：`packages/core` 放确定性规则，`packages/dsh-plugin` 只做工具薄壳。

**当前版本：v1.6.0（F3 体检 / F2 比较 / F1 多路线行情估算与逐件确认）。**

---

## 它能做什么

| 功能 | 说明 |
|---|---|
| **F3 配置体检** | 给一份现成配置单，指出硬伤（装不上 / 点不亮）、隐患、以及**我们查不到的信息** |
| **F2 配置比较** | 两份配置单对比，给条件化建议、升级路径与风险提示 |
| **F1 按预算生成** | 从需求与预算出发，联网找候选并生成 1–3 档配置 |

真实 DSH 验收以实际会话为准；没有通过验收的链路不会被写成“已支持”。

**它不做什么**（这是设计决定，不是待办）：不编造价格、不推荐渠道、不做品牌排名、不输出 0–100 品控评分。
价格只能来自用户或 DSH 工具返回，并带来源和时间。
理由很简单——没有权威数据支撑的评分是**伪精确**，比承认不知道更有害。

### 一句话原则

**兼容性、功率、尺寸这类事实性判断全部由确定性规则计算，绝不交给大模型猜。**
大模型只做两件事：把你的话转成结构化输入、把结论讲成你能听懂的话。查不到的数据就如实说"未获取"，**不猜、不脑补**。

---

## 安装

前置：已安装 DSH 桌面版（本插件在 DSH `0.2.0-rc.2` 上验证），且本机有 Node.js 与 pnpm。

```bash
# 1. 装依赖并构建插件
pnpm install
pnpm --filter dsh-plugin-zhuangji build

# 2a. 装进 desktop profile（本地路径安装，适合开发者）
dsh plugin --profile desktop add D:\dsh-zhuangji\packages\dsh-plugin

# 2b. 或从 tarball 安装（适合分发；先打包含数据）
pnpm --filter dsh-plugin-zhuangji build
cd packages/dsh-plugin && pnpm pack --pack-destination ../../dist
dsh plugin --profile desktop add D:\dsh-zhuangji\dist\dsh-plugin-zhuangji-1.6.0.tgz
```

装完后重启 DSH。在插件管理器里应能看到「装机辅助」卡片。

> **怎么确认它真的加载了**：插件激活时会打一行日志 `zhuangji activated: dsh-plugin-zhuangji@1.6.0（dataRoot=...）`。
> 每份体检报告末尾还会打印 `【体检版本】... · 【参数来源】已校验归属的原文声明 + 规格回执（不随包型号库）`；没有这一行就是旧会话/旧插件。
>
> 📦 **分发形态**：v1.6.0 以 tarball 分发（**不随包型号库**，不依赖仓库路径）；尚未发布到 npm。

### 排障

| 现象 | 处理 |
|---|---|
| 插件管理器里没有卡片 | 确认 `pnpm --filter dsh-plugin-zhuangji build` 成功（会生成 `lib/index.js`），再重启 DSH |
| peer 版本报错 | 本插件声明 peer `@deepseek-ai/cordis` 与 `@deepseek-ai/dsh-tools`；DSH 处于 RC 阶段，API 可能变，按报错提示对齐版本或用 `allow-version` 豁免 |
| 报告全是「请提供具体型号」 | 说明配置单里的型号没能识别。把配置单**连型号原文一起**粘贴，识别率更高 |

---

## 怎么用

新开一个会话，粘贴你的配置单（整机商页面复制过来的一大段也行），然后说：

> 帮我看看这份配置有什么问题

插件会引导模型：① 把你的配置单转成结构化数据 → ② 调用 `zhuangji_audit` 做确定性体检
→ ③ 对缺失硬字段自动生成 `researchTargets`，继续 `web_search` + `zhuangji_verify_spec`
→ ④ 讲结论给你听。

如果没有现成配置单，它会先问四件事（**一次问完，不连环追问**）：预算多少（含不含显示器外设）、拿来干什么、有没有旧件要复用、有没有硬性偏好（白色 / 静音 / 小机箱 / 避雷某个品牌）。

### 输出怎么读（三层投影）

默认只给你**结论层**——一句话结论 + 关键理由 + 风险 + **可以直接复制给卖家的问题**。

想深入时追问即可：

| 你问 | 它展开 |
|---|---|
| "明细呢 / 逐件对一下" | **数据层**：逐件对照、违规明细 |
| "凭什么这么说" | **依据层**：触发的规则 ID、信息来源等级、**信息缺口清单** |

> 报告里的「数据缺失」和「来源等级不足」是**两件不同的事**，不会混在一起报：
> 前者是**我们没有这项数据**，后者是**数据不够权威**。两者都会明确告诉你，也都不会被静默跳过。

---

## 数据来源与时效

| 项 | 说明 |
|---|---|
| **型号库** | **不随包任何 SKU 型号库**。运行期参数只来自配置单原文（用户声明）和本次会话通过 DSH `web_fetch` 取得的官网逐字证据（S1/S2） |
| **规格回执** | 模型先用 `web_search` 找官网，再由 `zhuangji_verify_spec` 重新抓页，校验标题、正文、逐字引用和 `targetRawText` 后签发回执；抓不到就写“未获取” |
| **开发测试数据** | `fixtures/` 与 `packages/core/test/fixtures/` 里的 OpenDB 快照仅用于开发测试，不进入安装包；这些数据仍遵循上游许可（**CC BY-NC-SA 4.0**） |
| **价格** | F3 不查价格；F1 只使用用户确认或 DSH 工具返回的当前价/区间，不输出未经工具返回的价格，不做历史价格曲线 |

安装包里没有 `data/catalog/`；`check-pack.mjs` 会拒绝任何试图把型号库打回包内的构建。

---

## 已知边界（诚实说明）

| 项 | 现状 |
|---|---|
| 参数核实 | 参数只认配置单原文或官网逐字证据；多套配置先用 `zhuangji_research_plan` 去重，由模型自动搜索/抓页；只有官网确实抓不到时才列 `CoverageGap`，不会把厂家规格先推给用户 |
| F2 / F1 实机回归 | 代码已实现；真实 DSH 配对与搜索仍需按实际会话验收 |
| 价格 | 只做当前价/区间；券后价如出现仅作因人而异的参考，不做历史曲线 |
| 售后政策证据 | 只采可核实的品牌政策原文；不把品牌评分或道听途说写成事实 |
| 品控评分、品牌排名、渠道推荐 | **明确不做** |

---

## 许可

**代码与数据分开授权**：

| 范围 | 许可 |
|---|---|
| 代码（`packages/`、`tools/` 等全部源码） | MIT |
| 开发测试用的上游型号数据（`packages/core/test/fixtures/catalog-profile-test/`） | **CC BY-NC-SA 4.0** |
| 本项目手工整理的最小测试库（`fixtures/catalog/`） | MIT（规格引自公开产品页） |

安装包不包含型号数据。测试夹具的来源署名、修改说明与使用约束见
[`packages/core/data/NOTICE.md`](packages/core/data/NOTICE.md)。

---

## 开发

```bash
pnpm -w typecheck   # 必须 0 error
pnpm -w lint        # 必须 0 error
pnpm -w test        # 必须全绿
pnpm --filter dsh-plugin-zhuangji build
```
