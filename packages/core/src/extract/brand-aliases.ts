/**
 * 品牌别名词典（T-2.1 的「① 词典」层）。
 *
 * 为什么需要：真实型号库来自 OpenDB，`brand` 字段是**英文名**（GALAX / MSI / SeaSonic），
 * 而中文商品标题写的是**中文名**（影驰 / 微星 / 海韵）。没有这张表，品牌信号全丢，
 * 抽取只能靠芯片型号，跨品牌误配风险显著上升（实测：中文标题全部落到 none）。
 *
 * 维护规则：
 *  - key = 标题中可能出现的中文/别名写法（小写；不含空格写法由匹配器做紧凑化处理）
 *  - value = 型号库中的 brandKey（以真实库 `_meta.json` 对应快照的品牌键为准）
 *  - 只收**确定的对应关系**；不确定的不写（宁可落到 low/none，也不猜）
 *  - 品牌越多，标题匹配命中率越高；新增品牌时先查库里的 brandKey 再登记
 *
 * 🚨 **value 必须与库里的 brandKey 逐字一致**（含连字符）。匹配器在 `brandDict()` 里
 * 用 `inCatalog.has(key)` 过滤，写错一个字符该别名就被**静默丢弃**——不报错、不告警，
 * 表现为「这个品牌怎么都匹配不上」。2026-10-19 实测：本表曾有 24 条这样的死映射
 * （`lian li` vs `lian-li`、`great wall` vs `greatwall`），涉及 90 次标题命中、
 * 45 条采集标题因此无品牌。`test/match.test.ts` 现有一条不变量测试拦截此问题。
 */

export const BRAND_ALIASES: Readonly<Record<string, string>> = {
  // —— 显卡 / 主板 ——
  影驰: "galax",
  七彩虹: "colorful",
  镭风: "colorful",
  铭瑄: "maxsun",
  盈通: "yeston",
  耕升: "gainward",
  索泰: "zotac",
  微星: "msi",
  华硕: "asus",
  玩家国度: "asus",
  技嘉: "gigabyte",
  雕牌: "gigabyte",
  华擎: "asrock",
  撼讯: "powercolor",
  蓝宝石: "sapphire",
  迪兰恒进: "powercolor",
  讯景: "xfx",
  映众: "inno3d",
  // 万丽（Manli）曾误映射为 pny，已删除：两者是不同厂商，且库中无 manli 品牌。
  // 证据见 `fixtures/titles/titles.jsonl` 中「万丽雪狐…」条目的 note（"万丽（Manli）未收录于 OpenDB"）。
  // 保留映射会把 PNY 的价格挂到万丽卡上（P1/P3）。待库收录 manli 后再登记。
  // 精粤曾映射为 joyjom，已删除：精粤官方英文名是 JGINYUE（库里没有），
  // 而 `joyjom` 在库中只有 1 条亚马逊机箱，挂上去会把机箱规格套到主板上（2026-10-19 研究方发现）。
  // 翔升（SOHOO）库中暂无 brandKey `sohoo`，暂不登记（死映射无收益且会误导后续维护）。
  东芝: "toshiba",
  创见: "transcend",
  银欣: "silverstone",
  宏碁: "acer",
  骨伽: "cougar",
  安耐美: "enermax",
  几何未来: "geometric-future",
  梵想: "fanxiang",
  金胜维: "kingspec",
  迪兰: "powercolor",

  // —— 内存 ——
  金士顿: "kingston",
  骇客神条: "kingston",
  十铨: "teamgroup",
  十铨科技: "teamgroup",
  芝奇: "g-skill",
  威刚: "adata",
  光威: "gloway",
  阿斯加特: "asgard", // ⚠️ 待库收录（见 PENDING_BRAND_KEYS）
  金百达: "kingbank",
  金泰克: "kimtigo", // ⚠️ 待库收录
  宇瞻: "apacer",
  佰维: "biwin",
  金邦: "geil",
  美光: "micron",
  镁光: "micron", // 「镁光」是「美光」的常见异写（同一厂商 Micron）
  海盗船: "corsair",
  美商海盗船: "corsair",
  英睿达: "crucial",
  三星: "samsung",
  海力士: "sk-hynix",
  金百达内存: "kingbank",

  // —— 存储 ——
  // 致态（ZhiTai）是长江存储（YMTC）的**消费品牌**，但库里是两个独立 brandKey：
  // `zhitai` 4 条（TiPlus7100 / TiPro9000）、`ymtc` 1 条（YMTC ZHITAI 512GB）。
  // 此前写成 `致态: "ymtc"`，靠库内 `brand` 字段（中文「致态」）在 brandDict 里**后写入覆盖**
  // 才碰巧能匹配——顺序一变就静默失效。改为直接指向正确键。
  致态: "zhitai",
  长江存储: "ymtc",
  朗科: "netac",
  雷克沙: "lexar",
  浦科特: "plextor",
  铠侠: "kioxia",
  西数: "western-digital",
  西部数据: "western-digital",
  希捷: "seagate",
  建兴: "liteon", // ⚠️ 待库收录
  台电: "teclast", // ⚠️ 待库收录
  七彩虹存储: "colorful",

  // —— 电源 / 机箱 / 散热 ——
  海韵: "seasonic",
  振华: "super-flower",
  航嘉: "huntkey",
  长城: "greatwall",
  鑫谷: "segotep",
  先马: "sama",
  爱国者: "aigo",
  安钛克: "antec",
  酷冷至尊: "cooler-master",
  酷冷: "cooler-master",
  九州风神: "deepcool",
  利民: "thermalright",
  猫头鹰: "noctua",
  乔思伯: "jonsbo",
  超频三: "pc-cooler",
  联力: "lian-li",
  追风者: "phanteks",
  恩杰: "nzxt",
  瓦尔基里: "valkyrie",
  分形工艺: "fractal-design",
  迎广: "in-win",
  金河田: "golden-field",
  大水牛: "bubalus", // ⚠️ 待库收录
  游戏悍将: "gamemax",
  富钧: "fsp", // ⚠️ 待库收录（库中只有 fsp-group，二者是否同一品牌需核实）
  全汉: "fsp-group",
  台达: "delta", // ⚠️ 待库收录
  海康威视: "hikvision", // ⚠️ 待库收录

  // —— CPU ——
  英特尔: "intel",
  龙芯: "loongson",
  // 超微：**有歧义，刻意不登记**。台湾语境「超微半導體」= AMD，大陆语境「超微」多指
  // Supermicro（库中有 `supermicro`）。两者一旦混同，会把服务器主板挂到 AMD 名下。
  // 待拿到来源再决定（见 fixtures/aliases/README.md）。
};

/**
 * 已知「库里还没有」的 brandKey。
 *
 * 🚨 这些映射**当前是死条目**：`brandDict()` 会用 `inCatalog.has(key)` 把它们过滤掉。
 * 保留是为了留住"这个中文品牌名对应这个英文厂商"的既有知识，等库扩充后自动生效。
 *
 * 为什么要显式列出来：死条目此前是**隐形的**，没人知道哪些映射在空转。
 * `test/match.test.ts` 有一条不变量测试——任何 value 必须「在库中」或「在此集合中」，
 * 新增的死映射会被测试拦下，逼你说明理由。
 */
export const PENDING_BRAND_KEYS: ReadonlySet<string> = new Set([
  "asgard",
  "kimtigo",
  "liteon",
  "teclast",
  "bubalus",
  "fsp",
  "delta",
  "hikvision",
]);

/**
 * 中文品牌名 → brandKey 的查询（大小写/空格宽松）。
 * 匹配器按「最长别名优先」查找，避免 "酷冷" 抢在 "酷冷至尊" 前面。
 */
export function lookupBrandAlias(alias: string): string | undefined {
  return BRAND_ALIASES[alias] ?? BRAND_ALIASES[alias.replace(/\s+/g, "")];
}
