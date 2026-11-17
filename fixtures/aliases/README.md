# 中文品牌名 → brandKey 核实报告

> 任务：为一批中文品牌名找到型号库中的 `brandKey`，并留下可复核的联网来源。
> 只产出数据，**未改任何代码**。核实日期：2026-10-19。

## 0. 结论速览

| 分类 | 数量 | 说明 |
|---|---|---|
| **成功（已写入 `brand-aliases.jsonl`）** | **14 条 / 14 个中文名** | 「美光」「镁光」是两种写法、同一个 `micron`，各占 1 行 |
| **确认不存在（库中无对应 brandKey）** | **16 个** | 英文厂商可核实，但库里没有这个键 |
| **无法确认（未写入）** | **5 个** | 英文厂商名核实不了，或预匹配候选被证据否定 |
| 已在 `brand-aliases.ts` 中、跳过 | 1 个 | 影驰 → `galax`（本次不重复登记） |

合计 14 + 16 + 5 + 1 = 36，与待核实清单去重后的条目数一致。

自检：`node tools/check-aliases.mjs` → **14 条校验、0 error**。

### 🚨 一条预匹配候选被否定（重要）

**玖合 ≠ JOYJOM。** 预匹配给的候选是 `joyjom`，但证据不支持：

- 库中 `joyjom` 只有 **1 条**：`case:joyjom:matx-case`，型号串是
  `Micro ATX Case PC Case: MATX Case DTX Mini PC ITX Desktop Computer Case ...`，
  来源是 BuildCores/OpenDB 收录的一条 **亚马逊机箱** 商品，与内存无关。
- 中文「玖合」= **JUHOR（深圳玖合精工科技有限公司）**，官网 <https://www.ju-hor.com/> 首页逐字写着
  `JUHOR玖合-深圳玖合精工科技有限公司-存储方案提供商`，产品是内存条/SSD（异刃、玲珑、星域、星舞等）。
- 采集标题里的 6 条「玖合…」正是这些内存型号（`玖合异刃`、`玖合玲珑`、`玖合星域RGB`），
  把它们挂到一条亚马逊机箱 SKU 上会直接造成误配（P1/P3）。
- 库中也没有 `juhor` 键。

**结论：不写入。** 玖合归入「无法确认」，等库收录 JUHOR 后再登记。

---

## 1. 成功条目（14 条）与来源

| 中文 | brandKey | 权威等级 | 来源 | 逐字证据 |
|---|---|---|---|---|
| 东芝 | `toshiba` | S1-official | toshiba.com.cn 首页 | `Toshiba Worldwide \| Toshiba Asia Pacific \| 东芝在华机构网站` |
| 创见 | `transcend` | S2-curated | detail.zol.com.cn/manufacturer/index337.html | `Transcend（创见）` |
| 银欣 | `silverstone` | S1-official | silverstonetek.com.cn/cn/page/about | `SilverStone Technology (银欣科技)成立于2003年` |
| 宏碁 | `acer` | S1-official | acer.com.cn/index.html | `Acer宏碁客户服务热线` |
| 骨伽 | `cougar` | S1-official | cougargaming.com.cn/about-cougar/ | `骨伽COUGAR 成立于2007年` |
| 安耐美 | `enermax` | S2-curated | m.ithome.com/html/899072.htm | `ENERMAX 安耐美 / 保锐（IT之家注：中国大陆市场使用安耐美，部分其它市场使用保锐）` |
| 金邦 | `geil` | S2-curated | detail.zol.com.cn/manufacturer/index289.html | `GEIL（金邦科技）` |
| 几何未来 | `geometric-future` | S1-official | geometricfuture.com.cn/brand-9.html | `2020年，Geometric Future【几何未来】团队为服务“设计”而结合` |
| 梵想 | `fanxiang` | S3-aggregator | cnpp.cn/pinpai/4083668.html | `梵想Fanxiang` |
| 美光 | `micron` | S1-official | cn.micron.com | `美光、美光徽标和所有其他美光商标均为 Micron Technology, Inc（美光科技股份有限公司）所有` |
| 镁光 | `micron` | S2-curated | diy.zol.com.cn/879/8793364.html | `美商镁光Micron` |
| 金河田 | `golden-field` | S2-curated | detail.zol.com.cn/power/goldenfield/ | `GoldenField（金河田）电源` |
| 金胜维 | `kingspec` | S1-official | kingspec.cn 首页 | `金胜维 KingSpec` |
| 迪兰 | `powercolor` | S2-curated | product.pconline.com.cn/itbk/company/subItcom/1203/2704260.html | `迪兰恒进为PowerColor在大陆的中文品牌` |

### 为什么有的「官网」没用上

- **创见**：中国官网（cn.transcend-info.com）**正文只写「创见」**，`Transcend` 只出现在
  `<meta name="description">` 和 logo 的 `alt` 里，正文里搜不到中英文并列，故改用 ZOL 厂商页。
- **金邦**：GeIL 官方简体站（geil.com.tw/zh-cn、geil.com.cn）通篇只有 `GEIL`，**不出现「金邦」**；
  `geilmemory.com` 证书 SNI 不匹配。改用 ZOL 厂商页（页首 `GEIL（金邦科技）`）。
- **梵想**：fanxiang.com 是 Vue SPA，HTML 里只有一个空 `<div id="app">`，正文需执行 JS 才有；
  只有 `<meta name="keywords" content="梵想,fanxiang">` 可逐字取证。为了满足「内容页逐字」，
  改用十大品牌网品牌页（S3，已在 note 说明）。
- **金河田**：官网只在 logo 的 `title` 属性里写 `金河田Goldenfield`，正文与页脚中英文名不同处一行，
  故改用 ZOL 电源频道标题 `GoldenField（金河田）电源`。
- **安耐美**：enermax.com 是繁体「保锐科技」站，站内不出现「安耐美」；`enermax.cn`、`cougar.cn`
  均连接超时。用 IT之家报道（S2），其正文明确说明大陆用「安耐美」、其它市场用「保锐」。

### 权威等级分布

| 等级 | 条数 | 站点 |
|---|---|---|
| S1-official | 7 | toshiba.com.cn、silverstonetek.com.cn、acer.com.cn、cougargaming.com.cn、geometricfuture.com.cn、cn.micron.com、kingspec.cn |
| S2-curated | 6 | detail.zol.com.cn ×3、m.ithome.com、diy.zol.com.cn、product.pconline.com.cn |
| S3-aggregator | 1 | cnpp.cn（梵想，已在 note 说明理由） |

---

## 2. 确认不存在（16 个，不写入 jsonl）

英文厂商可核实、但型号库里**没有**这个 `brandKey`。按任务要求逐条记录为结论：

| 中文 | 英文厂商 | 库中键 | 核实依据（内容页） |
|---|---|---|---|
| 万丽 | Manli（香港万利达科技集团） | 无 `manli` | manli.com.cn/cn/ 页脚：`This website is operated by Manli Technology Group Limited (“Manli”)`；页首 `香港万利达科技集团有限公司`，导航含 `关于万丽`。meta description 另有 `万丽（Manli）是香港万利达科技集团旗下的显卡品牌` |
| 世纪之星 | Century Star | 无 `centurystar` | product.myprice.com.cn/products/params_156788.html：`Century Star/世纪之星` |
| 小影霸 | HASEE | 无 `hasee` | product.yesky.com/product/254/254723/：`小影霸GT2+ ( HASEE GT2+ )` |
| 京东京造 | J.ZAO | 无 `jzao` | 178good.com/buy/jingzhao/：`京东自有品牌【京东京造】,于2018年1月正式上线(京造、J.ZAO均为旗下品牌)` |
| 金速 | KingFast | 无 `kingfast` | kfast.com.cn/cn/ 首页标题：`KingFast金速——专业专注固态硬盘-深圳市新金速存储技术有限公司` |
| 铨兴 | QUANXING | 无 `quanxing` | detail.zol.com.cn/manufacturer/index57131.html：`深圳市铨兴科技有限公司`、`铨兴`（英文名仅见电商标题 `铨兴(QUANXING)`） |
| 来酷 | Lecoo（联想子品牌） | 无 `lecoo` | lecoo.com 首页：`来酷 Lecoo Air14` |
| 昂达 | ONDA | 无 `onda` | onda.cn 首页页脚：`ONDA昂达电子版权所有` |
| 瀚铠 | VASTARMOR | 无 `vastarmor` | vastarmor.com 首页：`瀚铠 VASTARMOR` |
| 新乐士 | SAMNIX | 无 `samnix` | memory.zol.com.cn/manu_59521.shtml：`(samnix)新乐士内存大全` |
| 积至 | EVESKY | 无 `evesky` | detail.zol.com.cn/case/evesky/：`EVESKY（积至）机箱` |
| 玩嘉 | ICE（广州酷迈） | 无 `ice` | detail.zol.com.cn/manufacturer/index36302.html：`ICE（玩嘉）`、`广州酷迈电子产品有限公司` |
| 半岛铁盒 | PADO | 无 `pado` | pinpai.smzdm.com/5933/：`半岛铁盒 PADO`、标题 `半岛铁盒商城_PADO是什么牌子` |
| 立人 | E.mini | 无 `e-mini` | pinpai.smzdm.com/26857/：`立人 E.mini`、标题 `立人商城_E.mini是什么牌子` |
| 华南金牌 | HUANANZHI | 无 `huananzhi` | huananzhi.com 首页：`huananzhi华南金牌` |
| 华为 | HUAWEI | 无 `huawei` | huawei.com/cn/ 页脚：`华为技术有限公司`；首页 `HUAWEI Mate 90` |

> 说明：这些词**不是噪声**，是「库里确实没有」。等库扩充后可直接复用上表的英文名登记。

---

## 3. 无法确认（5 个，不写入）

| 中文 | 为什么无法确认 |
|---|---|
| **玖合** | 见 §0：预匹配候选 `joyjom` 被证据否定（那是亚马逊机箱），真实英文名是 **JUHOR**，库中无 `juhor`。既不满足「候选成立」，也无法给出可用键。 |
| **酷兽** | ZOL 厂商页只写中文「酷兽」，主体是「深圳市东望达贸易有限公司」，**没有可核实的英文品牌名**；库中也没有明显对应键。 |
| **稳科** | 同上：ZOL 主体「广州市联杰电子科技有限公司」，官网 wenkechina.com 是「上海稳科电气」的工业稳压器站，与机箱电源品牌疑非同一家，**不能确证同一厂商**。 |
| **动力火车** | 只找到中文品牌与机箱评测，**英文名与厂商主体均未核实**；donglihuoche.com 已跳转 whois 出售页。 |
| **砺算科技** | 显卡新厂，官网域名（lisuan-tech.com / lisuan.com / lisuan.cn）**全部不可达或不存在**，无法取得可复核的内容页，英文名（Lisuan？）无法确证。 |

---

## 4. 联网过程中被放弃的来源

| 站点 | 情况 | 处理 |
|---|---|---|
| `baike.baidu.com`、`zhuanlan.zhihu.com` | 403 / 反爬 | 放弃，换 ZOL / 太平洋 / IT之家 |
| `baike.so.com` | 全部 302 到 `qcaptcha.so.com` 验证码 | 放弃 |
| `www.silverstonetek.com/cn/` | HTTP 403（境外站） | 改用 `silverstonetek.com.cn` |
| `www.galax.com`、`www.manli.com`、`en.wikipedia.org` | 超时 / 不可达 | 放弃；万丽改用 `manli.com.cn` |
| `geilmemory.com` | TLS 证书 SNI 不匹配 | 放弃；金邦改用 ZOL |
| `detail.zol.com.cn` 品牌列表页 | 部分路径跳 `service.zol.com.cn/checking` 防刷验证 | 只用能直出的厂商页/文章页 |
| 京东 / 天猫 / 苏宁 / 亚马逊商品页 | **红线**：不抓电商主站商品页 | 一律不访问（`mall.jd.com`、`suning.com`、`amazon.*` 均跳过） |
| 慢慢买 | **红线**：robots 全面禁止 | 未访问 |
| 浏览器自动化 | **红线** | 全程只用 HTTP 抓取 + 搜索引擎发现 |
| 搜狗 / 360 / 必应 | 仅用于**发现**内容页 | 从未写入 `sourceUrl`（校验器也会拦 `/link?url=` 与 `/search`） |

补充：`kingspec.cn`、`geil.com.tw`、`toshiba.com.cn`、`acer.com.cn`、`fanxiang.com`、`goldenfield.com.cn`
的 `robots.txt` 要么不存在（返回 404/首页），要么只 Disallow 后台路径（`/admin/`、`/member/`），
本次访问的页面均不在禁止范围内。

---

## 5. 给实现方的三个提醒（不属本次改动范围）

1. **`brand-aliases.ts` 里 `精粤: "joyjom"` 很可能也是错的。**
   精粤的官方英文名是 **JGINYUE**（jginyue.com.cn 标题 `精粤JGINYUE官网`），
   而库里的 `joyjom` 是那条亚马逊机箱。建议在接线时一并复核（本次按要求未改代码）。
2. **`美光` 与 `英睿达` 是库里两个不同的键**：`micron`（30 条 OEM 内存）与 `crucial`（消费品牌）。
   标题写「英睿达」的不要落到 `micron`；写「美光/镁光」的也不要落到 `crucial`。
3. 「迪兰」映射到 `powercolor` 只在**品牌层**成立（迪兰恒进 = PowerColor 大陆中文品牌）。
   迪兰的大陆特供型号（如「酷能」「X战神」）未必在库，SKU 级仍需按型号匹配，不能凭品牌直接落 SKU。

---

## 6. 系列名（`series-aliases.jsonl`）—— 本轮的三个关键结论

> 本节由实现 agent 在系列名研究被中断后补做。**只写能确证到 SKU 的条目**；
> 其余全部记为「确认不存在 / 无法确认」，理由见下。

### 6.1 结论速览

| 问题 | 结论 | 置信 | 对标注集的影响 |
|---|---|---|---|
| 万丽「雪狐」→ PNY 的 7 条 RTX 5070？ | **否。库里没有 manli** | 高（S1 官网） | 原标注「拒答」是**对的**，不需改 |
| 影驰「魔刃」= 库中 `GALAX EX Gamer`？ | **未能确证，倾向「不是」** | 中 | 该条标注**存疑**，见 6.3 |
| 影驰「魔刃MAX」= 库中 `GALAX EX` 8GB？ | **否，且标题未写容量** | 高 | 原标注「拒答」是**对的**，不需改 |

### 6.2 万丽：库中无此品牌（S1 证据）

万丽 = **Manli（香港万利达科技集团）**，与 PNY 是两家不同厂商。官网逐字证据：

- <https://www.manli.com.cn/cn/>：导航含 `关于万丽`；页脚
  `This website is operated by Manli Technology Group Limited (“Manli”)`。
- <https://www.manli.com.cn/cn/product-NVIDIA_Graphics_Cards-148.html?page=2>：产品名逐字为
  `万丽 雪狐 GeForce RTX 5070 Ti OC 16GB GDDR7`、`万丽 星际 GeForce RTX 5070 OC 12GB GDDR7`、
  `万丽 星云 GeForce RTX 5070 Ti 16GB GDDR7`、`万丽 星舰 GeForce RTX 5070 Ti OC 16GB GDDR7`。
- 同页确认中文系列名：`GALLARDO 星舰系列`、`STELLAR 星际系列`、`POLAR FOX 雪狐系列`、
  `UF 无限火力系列`、`NEBULA 星云系列`。

**结论**：`万丽雪狐GeForce RTX 5070 OC 12GB GDDR7` 在库中**无对应 SKU**，应保持拒答。
`brand-aliases.ts` 里原有的 `万丽: "pny"` 是**事实错误**（会把 PNY 的规格/价格挂到万丽卡上），已删除。

### 6.3 影驰「魔刃」——未能确证，标注存疑（重要）

已确证的事实：

1. 影驰 RTX 5070 Ti 有**三个并列的中文系列**：「金属大师」「圣刃」「魔刃」。
   来源：<https://news.qq.com/rain/a/20251107A02J4900>，文中逐字为
   `影驰GeForce RTX 5070 Ti圣刃OC`、`影驰GeForce RTX 5070 Ti魔刃OC`。
2. 影驰官网（台湾站）列出的系列是：`名人堂系列 (HOF)`、`極限遊戲系列 (EXG)`、
   `Serious Gaming 系列 (SG)`、`1-Click OC 系列`（<https://www.galax.com/zh/about/>）。
   **该页没有「魔刃」这一项**，也没有中文「魔刃」与 `EXG` / `EX Gamer` 的并列文字。
3. 影驰国际站 RTX 5070 Ti 产品页只列 `GeForce RTX™ 5070 Ti 1-Click OC` 一款，
   页面**没有 `EX Gamer`**（<https://www.galax.com/en/graphics-card/geforce-rtx-50-series/geforce-rtx-5070-ti>）。

**判断**：「魔刃」是大陆市场的中文系列名，`EXG（極限遊戲系列）` 是台湾/国际站的系列名；
两者**可能是同一产品线的不同地区命名，但没有任何页面把「魔刃」与 `EX Gamer` 并列写出**。
按 P3「无来源映射不得进规则」，**不建映射**。

**对标注集的影响**：现有标注把
`影驰GeForce RTX 5070 Ti 魔刃 OC 16GB 显卡` → `gpu:galax:geforce-rtx-5070-ti-galax:16g`
（该 SKU 型号名为 `GALAX EX Gamer (1-Click OC) GeForce RTX 5070 Ti 16GB GDDR7`）。
**这条标注无法用可核实来源支持，应视为存疑**。可选处理（由方案负责人决定）：

- ① 改为「拒答」——最保守，准确率口径不受污染，但会少 1 条正样本；
- ② 保留，但在 `note` 里写明「系列名对应关系未确证」——诚实但会稀释指标含义；
- ③ 继续找 S1 级中英并列证据（如影驰大陆官网的系列介绍页）后再定。

🚨 注意：**不要**因为「魔刃 OC 16GB」里 16GB 与库中唯一 5070 Ti 的 16GB 吻合就直接认定同一 SKU——
同芯片同容量下仍可能有多个系列（圣刃 / 金属大师 / 魔刃），容量不构成系列证据。

### 6.4 「魔刃MAX」：标题未写容量 + 系列不同 → 必须拒答

库中 GALAX 的 RTX 5060 Ti 只有两条：

```
gpu:galax:geforce-rtx-5060-ti-galax:8g         GALAX EX GeForce RTX 5060 Ti 8GB GDDR7 Black
gpu:galax:geforce-rtx-5060-ti-16-gb-galax:16g  GALAX (1-click OC) GeForce RTX 5060 Ti 16GB GDDR7 Black
```

`影驰GeForce RTX 5060 Ti 魔刃MAX OC` 有两个独立的拒答理由：
① 「魔刃MAX」与「魔刃」是否为同一系列未确证；
② **标题没写显存容量**，而库中 8G / 16G 两个 SKU 都在售——即使系列确证了也不能替用户选容量。

当前匹配器给出 `8g`（confidence=low），这是**误配**，原因见 6.6。

### 6.5 已确证但**未**写入 jsonl 的系列（避免过度绑定）

| 中文 | 英文 | S1 证据 | 为什么不写入 |
|---|---|---|---|
| 超白金 | NITRO / NITRO+ | sapphiretech.com.cn：`蓝宝石 NITRO+ B650I WIFI超白金主板` | 库中 NITRO+ 有 **18 条**，一条 `zh` 只能绑一个 `variantKey`。已写入的 1 条只覆盖 RX 580 8GB（采集标题原文对应的型号），其余 17 条需逐条建映射 |
| 冰龙 | iCHILL | inno3d.com.cn：`iCHILL冰龙系列` | 库中 5080 只有 `Inno3D X3 OC ...`，型号名里是 **X3 而非 iChill**，无法确证同一 SKU |
| 复仇者 | Vengeance | 未取到 S1 中英并列页 | 库中 Vengeance 系列有 60+ 条（DDR3/DDR4 各代各容量），绑定任一条都是猜 |
| 骇客神条 | FURY / HyperX FURY | 未取到 S1 中英并列页 | 同上，且库里 `kingston` 与 `hyperx` 是**两个 brandKey**，需先确定归属 |
| 龙耀 | XPG LANCER 系列？ | 未确证 | 威刚 XPG 下有 LANCER / SPECTRIX / GAMMIX 多个子系列，「龙耀」对应哪个未确证 |
| 银爵 / 黑刃 / 白刃 | Soarblade / SharpBlade？ | kingbank.com 只有 `SOARBLADE`、无中文 | 官网**不出现**「银爵」「黑刃」，无法确证 |
| 魔刃 / 魔刃MAX | EXG / EX Gamer？ | 见 6.3 | 无并列证据 |

### 6.6 顺带发现的匹配器缺陷（不属别名问题）

`影驰GeForce RTX 5060 Ti 魔刃MAX OC` 被判为 `gpu:galax:geforce-rtx-5060-ti-galax:8g`（confidence=low），
而 `unstatedDiscriminatorDiff` 本应因「标题未写 vramGb、两 SKU 分别为 8G/16G」判歧义。实际未触发，
因为该逻辑只在 `cluster.length > 1` 且两候选都留在簇内时检查，而 16G 那条分数差距超出 `CLUSTER=8`。
**这是确定性代码的漏判，不是别名能修的**，记录给实现方。

### 6.7 系列名一节的统计

| 分类 | 数量 |
|---|---|
| 写入 `series-aliases.jsonl`（可确证到 SKU） | **1 条** |
| 已确证中英对照、但**无法**安全绑定到单一 SKU | 2 个（超白金、冰龙） |
| 确认库中无对应（万丽全系） | 1 个品牌 / 5 个系列名 |
| 无法确认（魔刃、魔刃MAX、银爵、黑刃、龙耀、复仇者、骇客神条等） | 7+ |
