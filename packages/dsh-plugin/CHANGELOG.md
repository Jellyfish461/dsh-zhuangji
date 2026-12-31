# Changelog

All notable changes to `dsh-plugin-zhuangji` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [SemVer](https://semver.org/).

## [Unreleased]

本文件只记录已发布版本。

## [3.0.2] - 2026-12-31

### Changed

- 重写中英文 README，用“配置体检 / 配置比较 / 按预算选配”说明三个核心功能，移除 F1/F2/F3 内部编号。
- 更新 DSH 插件展示简介，更清楚地说明确定性计算与未知项标注。

## [3.0.1] - 2026-12-31

### Changed

- 宿主兼容范围扩展到 DSH `0.3.0-rc.3` 与 `0.4.0-rc.2`，支持从插件市场直接安装到新版 DSH。
- 在 DSH `0.4.0-rc.2` 桌面版验证插件加载、三个确定性工具与默认 skill 注册。

### Fixed

- 修复 DSH 升级到 `0.4.0-rc.2` 后，`engines.dsh` 只声明 `^0.3.0-rc.3` 导致安装或启动被拒绝的问题。

## [3.0.0] - 2026-12-31

### Changed

- 改为 **薄工具 + 可编辑 skill**：只注册 `zhuangji_audit`、`zhuangji_compare`、
  `zhuangji_build` 三个无状态确定性工具和默认 `zhuangji` skill。
- 工具输入改为轻量 `Build` / `ObservedOffer`，每次调用独立、可重试、无固定调用顺序。
- 网页、规格与价格获取交给 DSH 宿主 computer use / `web_search` / `web_fetch` 和用户交互。
- 规格缺失、来源不完整、套装关系或非法金额进入 `CoverageGap` / `unverified` / `inputErrors`。
- 金额保持整数分，缺失保持 `null`；同一 `bundleId` 的套装价格只计一次。

### Removed

- 删除会话授权、规格/报价回执、动作审批、平台适配器、CUA 直连桥、浏览器配置和隐藏工作流。
- 删除随包型号库与旧的重型工具入口。
- 删除 CUA、浏览器自动化、审批相关依赖。

## [2.0.0] - 2026-12-17

### Changed

- 迁移到 DSH `0.3.0-rc.3` / Cordis `4.2.1` / Schemastery `3.20.1`。
- 规格与最终价格只接受授权浏览器直接采集的 `CaptureReceipt` / `CheckoutOffer`。
- F1 改为先展示 1–3 条路线，用户选择后按原子结算单元批量进入订单确认页。
- 外部动作使用 DSH 0.3 一次性审批；无应答、拒绝、取消或非 `allowed-once` 均失败关闭。
- 支持京东、淘宝/天猫、拼多多、抖音商城的统一浏览器适配器合同。

### Removed

- 删除 `web_search` / `web_fetch` 价格与规格回执、旧估算稿和逐件确认工作流。
- 删除提交订单、支付和账户修改能力。

## [1.6.0] - 2026-11-16

### Added

- `zhuangji_research_plan` 现在直接执行批量 `web_search`，返回按 S1/S2/S3 排序的来源。
- 多套配置工作流改为先自动搜索、再签规格回执、最后 audit/compare。

### Fixed

- 15 套配置场景中模型以“60+ 次搜索太慢”为由跳过全部联网核查。
- `researchRequired=true` 时仍输出分档推荐的问题；skill 明确禁止本轮给最终推荐。

## [1.5.0] - 2026-11-16

### Added

- 新增 `zhuangji_research_plan`：多套配置按品类/原文去重，生成规格核查任务。
- `zhuangji_audit` / `zhuangji_compare` 返回 `researchRequired`、
  `researchTargets` 和可直接执行的搜索 query。

### Changed

- skill 强制先由模型执行官网搜索和规格回执，不再把插槽、功耗、尺寸、接口等
  确定性参数直接推回用户。
- 多套配置先合并同型号任务，再逐件调用 `zhuangji_verify_spec`。
- `zhuangji_compare` 会规范化 Requirement，非法用途键降级为中性比较并显式回传原因。

### Fixed

- 非法 `usageWeights` 键导致 `Cannot read properties of undefined (reading 'cpu')`。

## [1.4.0] - 2026-11-16

### Added

- 新增 `zhuangji_verify_spec`：DSH 重新抓取单型号官网/可信规格页，校验页面标题、
  实际正文、逐字引用与 `targetRawText` 后签发 1 小时规格回执。
- F2 支持 `specObservationReceiptIdsA/B`，左右两侧规格证据严格隔离。
- F1 价格候选新增 `specReceiptIds`；兼容性 `declared` 只由规格回执重建。

### Changed

- `declared` 必须能在配置项 `rawText` 中定位；确定性标题抽取优先于模型声明。
- 插件不再接受自由填写的 `specObservations`；audit/compare/build 只消费规格 receiptId。
- 报告覆盖状态改为“部分官网观测 / 仅低权威观测 / 仅原文声明 / 未提供参数”。

### Fixed

- 声明值触发的 H 规则降级为 warning 后仍被计入 hard 组并影响 F2/F1。
- F2 声明瞬时 Part 以 `declared:<index>` 比较，导致不同规格被误判为同一件。
- F2 宣称使用官网观测但没有观测输入。

## [1.3.0] - 2026-11-16

### Changed

- **不再随包型号库**：删除 `data/catalog/`，运行期 `Catalog` 为空；
  F3/F2 的参数只来自配置单原文与本次会话提交的官网观测（S1/S2 + 逐字 `sourceQuote`）。
- 报告尾行改为 `【参数来源】原文声明 + 官网观测（不随包型号库）`。
- 型号库未收录相关话术改为“未提供官方参数 / 需官网规格页或卖家确认”。
- `zhuangji_audit` / `zhuangji_compare` 支持紧凑文本入参（`itemsText` /
  `buildAText` / `buildBText`），避免模型手写大段 Build JSON 时解析失败。

### Fixed

- 主板误配（TUF B850M-PLUS→ROG B850-A、B760M-F→B760-G）导致把 MATX 判成 ATX；
  新增芯片组 token、型号后缀、系列词校验。
- 重复数组字段（如 `supportedFormFactors=MATX; supportedFormFactors=ATX`）后值覆盖前值；
  现在合并数组，重复标量值不同直接报错。

### Verified

- `pnpm -w test`：**374 passed / 33 files**
- 金标准 **5/5**；typecheck 0 error / lint 0 error
- 打包清单不含 `data/catalog/`；`check-pack.mjs` 增加“禁止型号库回包”守卫

## [1.2.0] - 2026-11-09

### Added

- 契约 v1.12：支持原子价格单元和最多 3 条完整估算路线。
- CPU+主板等同 `bundleId` 的套装按整包计价一次，不拆成单品价格。
- 聚合站（什么值得买、慢慢买）和整理型日报可用于行情估算。
- 每条路线显示估算下界、上界和预算状态，并列出 GPU/CPU 核心备选。
- 用户反馈的实际平台价覆盖对应估算价，随后重新计算剩余预算。

### Verified

- `pnpm -w test`：**337 passed / 30 files**
- 金标准 **5/5**；typecheck 0 error / lint 0 error

## [1.1.1] - 2026-11-09

### Fixed

- 行情估算必须提供同时包含配件完整型号和价格的 `sourceQuote`。
- 整机配置文章、套餐/套装总价和配置总价不能反推或按比例拆成单品市场价。
- 移除单品类计划上限对估算候选的硬拒绝；允许内存等单品超档后按整机总预算重新平衡。
- 估算上限超过总预算时明确警告，而不是误称可买。

### Verified

- `pnpm -w test`：**335 passed / 30 files**
- 金标准 **5/5**；typecheck 0 error / lint 0 error

## [1.1.0] - 2026-11-01

### Added

- 契约 v1.10：新增 `PriceEstimate` / `GenerationDraft`，估算区间与成交价彻底分离。
- F1 行情估算草案：最近 7 天日报/行情稿可提供品牌、型号、规格和估算区间。
- F1 逐件确认工作流：先确认 GPU/CPU，再按主板、内存、硬盘、电源、散热、机箱逐项确认。
- 每确认一件，重新计算已确认总价和剩余待确认项；未确认件保持 `priceCents=null`。
- `zhuangji_build` 支持 `estimateCandidates` 与累计 `confirmedQuotes`，返回 `nextConfirmCategory`。

### Verified

- `pnpm -w test`：**333 passed / 30 files**
- 金标准 **5/5**；typecheck 0 error / lint 0 error

## [1.0.2] - 2026-10-23

### Fixed

- F1 不再要求模型运行 PowerShell 获取当前时间。
- 搜索结果提交给 `zhuangji_build` 时可省略 `offer.observedAt`，由工具执行时自动写入；
  已提供的旧时间不会被覆盖，仍按 24 小时规则拒收。

### Verified

- `pnpm -w test`：**328 passed / 29 files**
- 金标准 **5/5**；typecheck 0 error / lint 0 error

## [1.0.1] - 2026-10-22

> 修复真实测试暴露的 F1 价格失真、品牌缺失和“只有预算思路、没有完整配置单”问题。

### Changed

- F1 候选强制包含品牌、完整型号和电商平台；缺品牌或型号不能进入配置。
- 最终价格只接受京东、淘宝、天猫、拼多多、抖音商城的商品详情页；
  什么值得买等聚合站只能用于发现线索。
- 报价必须在 **24 小时内**采集，URL 域名必须与标注平台一致，逐字引用必须包含价格数字。
- `zhuangji_build` 新增 `planOnly`：先返回平台搜索顺序、八品类预算区间和候选必填字段。
- 缺少任一品类时明确列出缺失项并继续搜索，不允许输出部分配置冒充完整方案。
- 数据层逐件展示品牌、完整型号、电商平台、商品链接、价格引用和采集时间。
- 工具失败时 skill 明确禁止人工编写体检或比较结论。

### Verified

- `pnpm -w test`：**327 passed / 29 files**
- 金标准 **5/5**；typecheck 0 error / lint 0 error

## [1.0.0] - 2026-10-21

> F2/F1 功能版：配置比较与按预算生成可用，仍坚持确定性规则、来源纪律和“缺数据不猜”。

### Added

- **F2 配置比较**：`zhuangji_compare`，支持可比性归一化、逐件 Diff、条件推荐、升级路径与依据层。
- **F2 风险提示**：单条内存、QLC、白牌电源、明确无风扇、转接与价格口径作为可执行风险提示，
  不把 QLC/白牌直接判为低质。
- **F1 按预算生成**：`zhuangji_build`，从预算与用途出发，先选 CPU/GPU 锚件，再搜索其余件。
- **轻量 F1 策略**：用途目标、预算比例、CPU/GPU 平衡边界集中在代码策略表；不维护精确 SKU 商品库。
- **联网候选闸**：价格、内容页、逐字引用、S1/S2、E1/E2/E3、关键规格与时间完整才进入生成。
- 宽 200 的确定性 beam、85%–100% 预算收敛、1–3 档输出与逐件理由。

### Verified

- `pnpm -w test`：**316 passed / 27 files**
- typecheck 0 error / lint 0 error
- 金标准 **5/5**、标题评测主口径保持 **100% (58/58)**、误配 **0/89**
- 打包清单、别名和文档链接检查通过

### Known limitations

- F2 的 10 组真实配对评测等待功能测试反馈。
- F1 已通过 4 档预算 × 5 类用途的确定性矩阵；真实 DSH 搜索质量仍需线上联调。
- 价格层仅使用用户/工具返回的当前价，不做历史价格曲线。

## [0.9.6] - 2026-10-20

> 三套配置单终测后的最后一处纪律补丁：**没报违规 ≠ 检查通过**。

### Changed

- skill 新增硬规则：只有规则实际运行且无违规，才能说“已确认无冲突”；
  如果 `gaps` / `ruleRefs` 里出现该 `ruleId`，说明它因缺字段**跳过**，必须归入“未核实”。
- 典型：`psu.wattage-adequate` 需要 CPU/GPU TDP；只有电源 650W、没有 TDP 时是跳过，
  不能写成“电源够用”。

### Verified

- `pnpm -w test`：**228 passed**
- 标题评测 **100% (58/58)**、误配 **0/89**、拒答 **100% (31/31)**
- 金标准 **5/5**；打包检查通过

## [0.9.5] - 2026-10-19

> 修复「模型提交了官网观测，但工具拒绝后模型看不见原因」。

### Fixed

- **被拒观测直接打印在报告里**：新增 `【联网观测】已采纳 N 条，未采纳 M 条`，
  并逐条列出 `第 X 项 / 字段：原因`。模型不再只能看到“没采纳”而不知道该怎么改。
- **拒绝原因可执行化**：字段不对时列出该品类可用字段；数值带单位时提示“写 228，不要写 228mm”；
  authority 非法时列出四个合法值；`sourceQuote` 提示必须逐字；`itemIndex` 提示索引从 0 开始。
- **工具描述加完整示例**：GPU `lengthMm`、机箱 `maxGpuLengthMm`、散热器 `heightMm`、
  主板 `m2Slots` 等字段名直接给出，减少“字段名猜错”导致的拒绝。
- **报告强制输出逐项覆盖表**：每项标「已匹配型号 / 仅原文声明 / 联网观测 / 未收录」，
  不再只给一个「N 项未收录」的汇总数字。
- **skill 重试协议**：被拒后必须按原因修正并重试一次；只有字段权威等级变成 S1/S2 才算采纳，
  “提交过观测”不等于“工具采纳了”。

### Verified

- `pnpm -w test`：**228 passed**
- 标题评测 **100% (58/58)**、误配 **0/89**、拒答 **100% (31/31)**
- 金标准 **5/5**；打包检查通过

## [0.9.4] - 2026-10-19

> 第三次真实配置单测试后的「事实纪律」补丁：不改判定逻辑，只约束表达边界。

### Changed

- **结论边界**：只要还有影响安装/供电/散热的字段未核实，禁止说「这套没有任何安装硬伤」；
  必须改成「已确认项无硬伤；未核实项：……，不能据此判断整机没问题」。
- **来源纪律**：每个硬数字标 S1/S2/S3/用户声明/经验值（待核实）；
  经验值不得写进「官方硬数据」表；价格先统一口径再比较。
- **覆盖表**：结论后列出每项状态（已匹配 / 仅原文声明 / 联网观测 / 未收录），
  不再只报一个「N 项未收录」。

### Verified

- `pnpm -w test`：**228 passed**
- 标题评测 **100% (58/58)**、误配 **0/89**、拒答 **100% (31/31)**
- 金标准 **5/5**；打包检查通过

## [0.9.3] - 2026-10-19

> 修复「装上新版后，模型仍复用上一轮旧报告」的可诊断性。

### Added

- **报告末尾打印版本与库规模**：`【体检版本】dsh-plugin-zhuangji@0.9.3 · 【型号库】988 条`。
  用户一眼就能判断这份报告是不是新会话、新插件产出的。
- skill 增加硬规则：用户说「再测一次 / 重新体检」也必须**重新调用** `zhuangji_audit`，
  禁止复用上一轮报告或凭记忆回答；报告末尾没有版本行就说明工具没被调用。

### Fixed

- 旧会话里模型可能直接复述上一轮结论（包括已被 v0.9.1 删除的「问预算」「小测试库」话术）；
  版本行让这种“旧答案”无法再冒充新结果。

## [0.9.2] - 2026-10-19

> 型号库从「12652 条 SKU 镜像」切换为「988 条兼容性画像」。

### Changed

- **默认包只带兼容性画像**：CPU 68 / 主板 300 / 显卡 300 / 电源 200 / 机箱 120，
  共 **988 条**；全部通过 `[req]` 校验，加载约 8ms。
- **内存 / 硬盘 / 散热器不按 SKU 随包**：它们的型号对兼容性判断增量很小，
  统一走原文 `declared` + 联网观测；缺关键字段的品类（散热器 `tdpRatingW` 全缺）
  不再用空壳条目假装覆盖。
- 全量 OpenDB 快照不再作为数据包保留；开发需要时用 `tools/build-catalog.mjs`
  重新生成到 gitignored 的 `data/catalog-full/`，再由 `tools/build-profile-catalog.mjs`
  生成画像。

### Fixed

- 标题匹配：ASUS 压缩后缀 `-O16G` 不再被当成「系列区分词」，
  避免 `PRIME` 与 `TUF` 靠同一后缀平局；89 条评测恢复 **100% (58/58)**。

### Verified

- `pnpm -w test`：**228 passed**
- `tools/eval-match.mjs`：准确率 **100% (58/58)**、误配 **0/89**、拒答 **100% (31/31)**
- `tools/eval-golden.mjs`：**5/5**
- `pnpm catalog:audit`：988 条，5 个品类全部 `[req]` 完整

## [0.9.1] - 2026-10-19

> 修复真实整机配置单「9 个件全部未收录 → 整个体检退化成查不了」的问题。

### Fixed

- **未命中 SKU 时继续用原文参数体检**：确定性抽取 CPU/主板插槽（i5-14490F → LGA1700、
  B760M-F → LGA1700）、内存代数（D4/D5）、内存套装（`8G×2` → 2×8GB、3200 C16）、
  电源效率与模组（白牌直出 → 80Plus White / 非模组）、散热类型（4热管单塔 → 风冷）、
  存储接口（原文写 NVMe/M.2/SATA 时）。
- **追问话术区分两种未命中**：「没写型号」才问品牌型号；「写了但型号库未收录」改为
  承认原文并只问缺的关键规格，不再让用户重复提供已经写过的型号。
- **结论不再以「未发现硬伤」开头**：当超过一半部件未收录时，首句改为
  「本次体检覆盖不足：N/M 项型号未收录……这不能当作整机没问题」。
- **skill 修正**：教模型填 `declared`；F3 不问预算/用途（那是 F1 的事）；
  未识别不等于「型号库很小」，禁止猜测库规模。
- **工具返回 `catalogStats`**（总条数与各品类条数），让模型能如实说明型号库规模。

### Verified

- `pnpm -w test`：**228 passed**
- `tools/eval-match.mjs`：89 条主口径，准确率 **100% (58/58)**、误配 **0/89**、拒答 **100% (31/31)**
- `tools/eval-golden.mjs`：**5/5**

## [0.9.0] - 2026-10-19

> **第一个对外发布的版本。只包含 F3 配置体检。** F2 / F1 / 价格层尚未实现，README 与
> 插件描述均已如实标注。

### Added

- **F3 配置体检 `zhuangji_audit`**
  - 输入一份配置单（Build JSON），输出三层投影：结论层 / 数据层 / 依据层。
  - 硬伤（装不上 / 点不亮）、性能与兼容隐患、信息缺口分开陈述；
    `mustClarify` 给出可直接复制给卖家的问题。
- **`zhuangji` skill**：把配置单转成 Build、规定追问顺序、输出规范与禁止事项。
- **网页规格补全（R2）**
  - 模型可用 `web_search`/`web_fetch` 查规格，作为 `specObservations` 提交：
    每条必须带 `authority`、`sourceUrl`、**逐字** `sourceQuote`、`fetchedAt`。
  - 校验闸拒绝：无引用 / 搜索页 / 字段不属于该品类 / 数值超出合理范围；
    被拒条目**如实回传原因**，不静默丢弃。
  - 分级门控：S1/S2 可支撑硬性结论；S3/unknown 只出风险提示；多来源冲突不出硬性结论。
- **用户声明的规格（R1）**：即使没匹配到 SKU，也能用「850W 金牌」这类已写明的参数参与判定，
  结论标注为推算值（`basis: "estimated"`）。
- **档位区间判定**：只知道「RTX 5080」而不知具体型号时，按芯片档位给出长度/功耗区间风险。

### Data

- 型号库 **12,652 条**（BuildCores OpenDB 快照 + 中国型号补充 8 条，8 大件）。
- 其中 **2,708 条**缺必填判定字段，报告里如实显示为"数据缺失 / 无法判定"，不用近似值填充。
- 上游版本、抓取时间与条目数记录在 `data/catalog/_meta.json`，可重复构建。

### Known limitations

- 真实整机商配置单约 **6/10** 项能自动识别型号；其余会请求补充，而不是猜。
- 中文系列名（如"魔刃""银狐"）覆盖不足；未登记的系列会被拒答。
- **价格：未实现**。本版本不查价，也不会输出任何未经工具返回的价格。
- **F2 配置比较、F1 按预算生成：未实现。**
- 观测缓存目前**只写不读**（`$DSH_HOME/zhuangji/spec-observations.jsonl`），尚未复用。

### License

- 代码 MIT；型号库数据 **CC BY-NC-SA 4.0**（BuildCores OpenDB）。
  署名与改动说明见 `data/NOTICE.md`。
