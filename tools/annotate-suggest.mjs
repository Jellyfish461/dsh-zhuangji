/**
 * T-2.3 标注建议器（rule-v1）—— 为 `fixtures/titles/raw-harvested.jsonl` 的采集标题**提出**标注。
 *
 * 用法：
 *   node tools/annotate-suggest.mjs                 # 打印统计与抽样
 *   node tools/annotate-suggest.mjs --jsonl         # 输出可直接并入 titles.jsonl 的 JSONL
 *   node tools/annotate-suggest.mjs --review 40     # 打印前 40 条「决定」供人工抽检
 *   node tools/annotate-suggest.mjs --disagree      # 只看「匹配器给了 partId、本工具判拒答」的分歧
 *
 * 🚨 **为什么需要它、以及它的纪律**
 *
 * T-2.3 要求 200–500 条**真实采集**标题。人工逐条标注 600+ 条不现实，但直接采信匹配器的输出
 * 会把指标变成**自我印证**（R9：自造/同源样本必然虚高）。所以本工具走第三条路：
 *
 *   **它只用「抽取层」的结果（品牌 / 类目 / 芯片 / 标题写明的规格），判定则走一套
 *   与匹配器打分无关、且严格得多的「包含判据」。**
 *
 * 判据（rule-v1）—— 一条候选必须**全部**满足：
 *   ① 同品类；② 品牌相同（标题没写品牌 → 直接弃权，不标注）；
 *   ③ 芯片相同（GPU 精确比对去厂商前缀后的芯片键；主板用包含）；④ 标题写明的规格全部一致
 *      （显存 / 容量 / 功率 / 频率 / 套装条数 / 单条容量 / 内存代际 / 散热类型 / 冷排）；
 *   ⑤ **标题里的「区分性词」必须全部出现在候选自身**（型号键 + 型号名 + 别名）—— 这是本工具
 *      比匹配器严格的地方，也是它能独立于匹配器的原因：匹配器是**打分**，这里是**全包含**。
 *
 * 判定：通过全部条件的候选**恰好 1 条** → 记为该型号；0 条 → 记拒答；≥2 条 → 记拒答（歧义）。
 *
 * ⚠️ 本工具产出的标注 `annotatedBy = "rule-v1"`，与人工标注**分开统计**（见 tools/eval-match.mjs）。
 *    自动标注仍可能有错，故 `--review` / `--disagree` 必须人工抽检后才可并入正式标注集。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const { loadCatalog } = await import(
  new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
);
const { BRAND_ALIASES } = await import(
  new URL("../packages/core/src/extract/brand-aliases.ts", import.meta.url).href
);
const { extractFields } = await import(
  new URL("../packages/core/src/extract/match.ts", import.meta.url).href
);

const argv = process.argv.slice(2);
const wantJsonl = argv.includes("--jsonl");
const wantDisagree = argv.includes("--disagree");
/**
 * `--trust-category`：以**采集来源页面的类目**（`raw-harvested.jsonl` 的 `category` 字段）
 * 作为候选池的类目，而不是依赖标题里出现"散热器/机箱/电源"等中文词。
 *
 * 🚨 为什么需要（2026-10-14 实测）：类目先验完全依赖那些中文类别词，而**商品标题通常不写**
 * —— 用采集数据的来源类目做对照，抽取层的类目正确率是
 * cooler **0%** / case **0%** / storage 16% / motherboard 18% / psu 26% / cpu 70% / gpu 80% / memory 87%。
 * 不放开这一项，651 条里有一多半根本进不了标注流程。
 *
 * 这**不是"用答案做题"**：来源类目是标题的溯源信息（它来自 ZOL 的品类列表页），
 * 不是从标题猜出来的；型号判定仍走品牌 + 规格 + 全包含判据。
 */
const trustCategory = argv.includes("--trust-category");
const reviewIdx = argv.indexOf("--review");
const reviewN = reviewIdx >= 0 ? Number.parseInt(argv[reviewIdx + 1] ?? "30", 10) : 0;

/** 纯规格/数字 token：匹配它们只说明规格相同，不构成「区分性词」（规格另有 specMismatch 专门比对） */
const SPEC_TOKEN_RE = /^(\d{1,4}(gb|tb|w|g|mm)|\d{3,4}|\d{0,1}\d{4})$/;

/**
 * 厂商填充词：几乎每条同芯片标题都写，**不构成型号区分信息**（芯片本身已由 chipset 精确比对过）。
 * 🚨 与下面的「噪声词」分开维护：这里排除的是**厂商词**，不是**系列/版本词**。
 */
const VENDOR_FILLER = new Set([
  "geforce", "radeon", "nvidia", "amd", "intel", "rtx", "gtx", "rx", "arc",
  "ti", "super", "xt", "xtx", "gre", "core", "ryzen", "threadripper",
]);

/**
 * ASCII 噪声词：颜色 / 接口协议 / 板型 / 认证 / 通用尾词。
 * 🚨 刻意 **不含** `gaming` / `oc` / `duo` / `slim` / `dual` / `triple` / `mini` / `advanced`
 * 等词 —— 它们在库里正是 SKU 区分维度（实测：把 `oc` 当噪声就无法区分 GAMING TRIO 与 GAMING TRIO OC）。
 */
const ASCII_NOISE = new Set([
  "the", "and", "with", "for", "new", "version", "series", "edition", "plus", "pro", "max",
  "argb", "rgb", "wifi", "bt", "atx", "matx", "itx", "eatx",
  "card", "graphics", "computer", "case", "power", "supply", "modular", "certified", "non",
  "gold", "platinum", "bronze", "titanium", "white", "black", "silver", "gray", "grey", "red",
  "blue", "green", "pink", "gddr5", "gddr6", "gddr6x", "gddr7", "hbm2", "hbm3", "lcd", "led",
  "full", "semi", "v2", "v3", "mm", "inch", "type", "gen", "generation",
]);

/** 中文类别/属性词（含颜色）：出现它们不代表「系列名」 */
const CJK_ATTR = new Set([
  "风冷", "水冷", "冷排", "扣具", "散热", "散热器", "机箱", "主板", "内存", "电源", "显卡", "显存",
  "固态", "硬盘", "处理器", "显示器", "键鼠", "键盘", "鼠标", "风扇", "一体式", "全模组", "半模组",
  "直出", "金牌", "银牌", "铜牌", "白金牌", "钛金牌", "认证", "盒装", "散片", "二手", "拆机", "全新",
  "公版", "非公", "白色", "黑色", "银色", "版", "款", "中文", "原封", "行货", "支持",
]);

/**
 * 「多余词」判据用的**最小填充词表**：只排除纯粹的连接/形式词。
 *
 * 🚨 与上面的 ASCII_NOISE **刻意不同**：`plus` / `pro` / `max` / `gaming` / `oc` 在这里**算内容词**。
 * 原因（实测两个错误标注）：`技嘉B650M GAMING WIFI` 被标到 `gaming-b650m-**plus**-wifi`、
 * `ROG RYUJIN III 240 ARGB` 被标到 `rog-ryujin-iii-**extreme**` —— 都是因为候选**多出来的词**
 * 被当成噪声忽略了。判「候选有没有多余信息」时必须严格，否则等于放行。
 */
const MINIMAL_FILLER = new Set([
  "the", "and", "with", "for", "new", "version", "series", "edition", "gen", "generation", "type",
]);

function keyify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** 芯片键（镜像 core 的 chipsetKey，用于独立判定） */
function chipsetKey(p) {
  const raw = p.specs?.chipset;
  if (typeof raw !== "string") return null;
  return keyify(raw).replace(/^(geforce|radeon|nvidia|amd|intel)/, "");
}

function tokenSet(s) {
  return new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 2));
}

/**
 * 候选自身能提供的「粘连形式」集合 —— 必须与 core 的归一规则一致。
 *
 * 🚨 这解决了一个会**直接产生错误标注**的陷阱：标题 `AMD Ryzen 7 5700X` 的区分性词是 `5700x`，
 * 而 `5700x` 恰好是库中 `5700x3d` 的**前缀**。若用「紧致串包含」判定，它会被判成命中
 * —— 实测把 `5700X` 标成了 `5700X3D`、`5800X` 标成 `5800XT`、`5900X` 标成 `5900XT`
 * （与 core 注释里记录的 `245k` vs `245KF` 是同一个陷阱）。
 * 因此粘连形式必须**整词相等**，不能子串包含。
 */
function gluedForms(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b(rtx|gtx|rx)\s?(\d{3,4})\s?(ti|super|xtx|xt|gre|x)?/gi)) {
    const g = `${m[1]}${m[2]}${m[3] ?? ""}`.toLowerCase();
    if (g.length >= 4) out.add(g);
  }
  for (const m of text.matchAll(/(\d{3,5})\s?(x3d|xt|ks|kf|k|f|t|g|x|ge|h|hx)\b/gi)) {
    out.add(`${m[1]}${m[2]}`.toLowerCase());
  }
  return out;
}

/**
 * 抽取标题的「区分性词」：既不是品牌词、也不是纯规格、也不是噪声词。
 * 返回 { words, cjk } —— cjk 单独返回，因为中文系列名必须由候选**自身**认领。
 */
function distinctive(titleTokens, brandWords) {
  const words = [];
  const cjk = [];
  for (const tok of titleTokens) {
    if (brandWords.has(tok)) continue;
    if (/[\u4e00-\u9fff]/.test(tok)) {
      let rest = tok;
      // 按词长降序剥离属性词（`散热` 先于 `散热器` 会留下孤字）
      for (const w of [...CJK_ATTR].sort((a, b) => b.length - a.length)) rest = rest.split(w).join("");
      if (rest.length > 0) cjk.push(tok);
      continue;
    }
    if (SPEC_TOKEN_RE.test(tok)) continue;
    if (VENDOR_FILLER.has(tok)) continue;
    if (ASCII_NOISE.has(tok)) continue;
    words.push(tok);
  }
  return { words, cjk };
}

/**
 * 从原始标题里补出**型号字母后缀**（单字符，core 的分词会按 `length>=2` 丢掉它们）。
 *
 * 🚨 为什么必须补：`华硕ROG STRIX B550-F GAMING` 与 `B550-I`、`微星B450-A PRO` 与裸 `b450`
 * 的差别**全在那一个字母上**。丢掉它，两条标题都会"唯一幸存"到错误的候选上
 * —— 实测正是这两个样本产生了错误标注。
 */
function letterCodes(rawTitle) {
  const t = String(rawTitle).toLowerCase();
  const out = [];
  // 形如 `B550-F` / `B450-A` / `B550M-E`：芯片代号（允许 0–2 个尾字母）+ 单字母后缀
  for (const m of t.matchAll(/([a-z]\d{2,4}[a-z]{0,2})-\s?([a-z])(?![a-z0-9])/g)) out.push(`${m[1]}${m[2]}`);
  return out;
}

/** 标题写明的规格是否与候选一致（返回不一致的原因；null = 一致或标题未写） */
function specMismatch(f, p) {
  const s = p.specs ?? {};
  const eq = (field, want, tol = 0) => {
    if (want === undefined || want === null) return null;
    const got = s[field];
    if (typeof got !== "number") return null; // 库里没数据 → 不据此否决（不猜）
    return Math.abs(got - want) <= tol ? null : `${field}: 标题${want} vs 库${got}`;
  };
  return (
    eq("vramGb", f.vramGb) ??
    eq("capacityGb", f.capacityGb, 24) ??
    // 🚨 内存的「总容量」字段是 totalCapacityGb（不是 capacityGb）。
    // 漏掉它会产生错误标注：实测 `金士顿FURY Beast 32GB DDR4 3200（KF432C16BB/32）`
    // 被标成 `ddr4-3200-4g-kit1` —— 32GB 与 4GB 完全不同的 SKU。
    (p.category === "memory" ? eq("totalCapacityGb", f.capacityGb) : null) ??
    eq("wattageW", f.wattageW) ??
    eq("speedMts", f.speedMts) ??
    eq("kitCount", f.kitCount) ??
    eq("perStickGb", f.perStickGb) ??
    eq("radiatorSizeMm", f.radiatorMm) ??
    (f.memoryType && s.memoryType && s.memoryType !== f.memoryType ? "memoryType" : null) ??
    (f.coolerType && s.type && s.type !== f.coolerType ? "cooler.type" : null)
  );
}

const catalog = await loadCatalog(
  path.join(ROOT, "packages", "core", "test", "fixtures", "catalog-profile-test"),
);

/**
 * 预计算每个候选的「文本 token 集合 + 粘连串」——逐条标题重复构建会让 651 × 1.2 万 的
 * 内层循环变成分钟级（实测跑不完）。这里只算一次。
 */
const partText = new Map();
for (const p of catalog.parts) {
  const text = [p.modelKey, p.model, ...(p.aliases ?? [])].join(" ");
  partText.set(p.variantKey, { tokens: tokenSet(text), glued: gluedForms(text), compact: keyify(text) });
}

/**
 * 候选是否**足够具体**：modelKey 里除品牌词、芯片代号、厂商填充词、规格、噪声词之外，
 * 还必须剩下至少一个"系列/型号词"。
 *
 * 🚨 为什么必须有这道闸（2026-10-14 实测）：库里存在一批 **modelKey 就等于芯片组名**的
 * 泛化条目（`motherboard:asus:b660` / `msi:b450m` / `gigabyte:h81` / `asrock:a520m` …）。
 * 它们会变成"磁场"：`华硕PRIME B660M-K D4`、`技嘉H81M-S1` 这种具体型号会被吸到它们身上，
 * 于是自动标注给出**明显错误**的标签。加闸后这类映射一律弃权。
 */
function isSpecific(p) {
  const chip = chipsetKey(p) ?? "";
  const brandToks = tokenSet(`${p.brand ?? ""} ${p.brandKey}`);
  /**
   * 🚨 「家族代号」条目：modelKey 去掉品牌词后只剩一个「字母+数字」代号
   *（`amd-a4` → `a4`）。它代表**整个家族**（A4 6300B / A4 3400 / A4 7300 …），
   * 不是某个具体 SKU。必须先判这一条——否则它会在下面的 rest 里"幸存"，
   * 把三条不同的 CPU 全吸到同一个 SKU 上（实测 2026-10-19）。
   *
   * 只对 `bare.length <= 1` 生效，不会误伤 `s500` / `a400` / `nv3` 这类真实系列
   *（它们的 modelKey 里还有容量等 token，bare.length ≥ 2）。
   */
  const bare = [...tokenSet(p.modelKey)].filter((t) => !brandToks.has(t));
  if (bare.length <= 1 && bare.every((t) => /^[a-z]{0,3}\d{1,4}[a-z]{0,2}$/.test(t))) return false;

  const rest = [...tokenSet(p.modelKey)].filter(
    (t) =>
      !brandToks.has(t) &&
      !VENDOR_FILLER.has(t) &&
      !ASCII_NOISE.has(t) &&
      !SPEC_TOKEN_RE.test(t) &&
      // 🚨 裸「芯片组/部件代号」不算系列词：`h310m` / `a520m` / `b450m` / `a10` / `fm2` 这类
      // 只说明"哪个芯片组/哪个家族"，不说明"哪个具体型号"。实测 `技嘉H310M S2` 被裸 `h310m`
      // 吸走、`AMD A10-7800` 被裸 `a10` 吸走，都是这样来的。
      !/^[a-z]{0,3}\d{2,4}[a-z]{0,3}$/.test(t) &&
      t !== chip &&
      !chip.includes(t),
  );
  return rest.length >= 1;
}
/** 按品类分桶，避免每条标题都扫全库 */
const byCategory = new Map();
for (const p of catalog.parts) {
  if (!byCategory.has(p.category)) byCategory.set(p.category, []);
  byCategory.get(p.category).push(p);
}

/** 品牌字典（与 core 一致：中文别名 + 库内品牌名），用于直接调用抽取层 —— 不必跑整个打分器 */
const brandDict = new Map();
{
  const inCatalog = new Set(catalog.parts.map((p) => p.brandKey));
  for (const [alias, key] of Object.entries(BRAND_ALIASES)) {
    if (inCatalog.has(key)) brandDict.set(alias.toLowerCase(), key);
  }
  for (const p of catalog.parts) {
    if (typeof p.brandKey === "string" && p.brandKey.length > 0) {
      brandDict.set(p.brandKey.toLowerCase(), p.brandKey);
      if (typeof p.brand === "string" && p.brand.trim() !== "") brandDict.set(p.brand.toLowerCase(), p.brandKey);
    }
  }
}

/** 该品牌在字典里的全部别名（中文名也在内）—— 用于把标题里的 `技嘉`/`华硕` 认成品牌词 */
function brandAliasesOf(brandKey) {
  const out = new Set([brandKey.toLowerCase()]);
  for (const [alias, key] of brandDict) if (key === brandKey) out.add(alias);
  return out;
}

const raw = readFileSync(path.join(ROOT, "fixtures", "titles", "raw-harvested.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));

const decisions = [];
let skipped = 0;

for (const r of raw) {
  const f = extractFields(r.title, brandDict);
  const poolCategory = trustCategory ? r.category : f.category;
  if (poolCategory == null || f.brandKey === null) {
    skipped += 1;
    const why =
      poolCategory == null && f.brandKey === null
        ? "skip:无类目且无品牌"
        : poolCategory == null
          ? "skip:无类目"
          : "skip:无品牌";
    decisions.push({
      title: r.title,
      category: r.category,
      expectedVariantKey: null,
      why,
      survivors: [],
      survivorCount: -1,
      match: null,
    });
    continue;
  }
  const brandWords = brandAliasesOf(f.brandKey);
  const { words, cjk } = distinctive(f.tokens ?? [], brandWords);
  const letterCode = letterCodes(r.title);
  /**
   * 🚨 标题的「区分性词」为空 → **直接弃权**，不标注。
   * 反例（实测）：`长城X7 黑色` / `长城X6` —— 标题里没有任何能定位 SKU 的型号词
   * （`x7` 是 2 字符且不在放行名单里，会被分词丢掉），于是"唯一幸存者"规则会把
   * **全库唯一那条长城电源**（其实是 X6 650W）贴上去。那不是识别，是碰运气。
   */
  if (words.length === 0 && cjk.length === 0) {
    skipped += 1;
    decisions.push({ title: r.title, category: poolCategory, expectedVariantKey: null, why: "skip:标题无可定位的区分性词", survivors: [], survivorCount: -1, match: null });
    continue;
  }

  const survivors = [];
  for (const p of byCategory.get(poolCategory) ?? []) {
    if (p.brandKey !== f.brandKey) continue;
    if (!isSpecific(p)) continue; // 泛化条目（modelKey 就是芯片组名）不做标注对象
    if (f.chipsetNorm !== undefined) {
      if (poolCategory === "gpu") {
        if (chipsetKey(p) !== f.chipsetNorm) continue;
      } else if (poolCategory === "motherboard") {
        const libc = chipsetKey(p) ?? "";
        if (!libc.includes(f.chipsetNorm) && !keyify(p.model ?? "").includes(f.chipsetNorm)) continue;
      }
    }
    const mismatch = specMismatch(f, p);
    if (mismatch !== null) continue;

    const { tokens: tset, glued, compact } = partText.get(p.variantKey);
    // ⑤ 区分性词必须**全部**出现在候选自身（含粘连形式，但**整词相等**、不做子串包含）
    //    型号字母后缀（如 `B550-**F**`）单独判：必须出现在候选的粘连串里
    const missing = [...words, ...cjk].filter((w) => !tset.has(w) && !glued.has(w));
    const missingLetter = letterCode.filter((code) => !compact.includes(code));
    if (missing.length > 0) continue;
    if (missingLetter.length > 0) continue;

    /**
     * ⑥ **反向**覆盖：候选的 `modelKey` 里也不许有标题没有的「内容词」。
     *
     * 🚨 只有 ⑤（标题词 ⊆ 候选）是不够的 —— 候选**多出来的词**正是两个实测错误标注的成因：
     *   `技嘉B650M GAMING WIFI` → `gaming-b650m-**plus**-wifi`
     *   `ROG RYUJIN III 240 ARGB` → `rog-ryujin-iii-**extreme**`
     * 豁免项：品牌词、厂商填充词、最小填充词、以及**已被 specMismatch 比对过**的容量/功率/规格 token
     *（如库里的 `1000gb` 对应标题的 `1TB`）—— 但**仅在标题真的写了该项规格时**才豁免：
     * 实测 `三星870 EVO`（标题没写容量）被放行到 `990-evo-**2000gb**:2tb`，
     * 就是因为把 `2000gb` 与 `990` 无条件当成了规格噪声。而 `990` 其实是 990 EVO 的型号词。
     */
    const titleTokens = new Set([...(f.tokens ?? []), ...gluedForms(r.title)]);
    const specStated = {
      capacity: f.capacityGb !== undefined,
      power: f.wattageW !== undefined,
      speed: f.speedMts !== undefined,
      radiator: f.radiatorMm !== undefined,
    };
    const pBrand = tokenSet(`${p.brand ?? ""} ${p.brandKey}`);
    const extra = [...tokenSet(p.modelKey)].filter(
      (t) =>
        !pBrand.has(t) &&
        !VENDOR_FILLER.has(t) &&
        !MINIMAL_FILLER.has(t) &&
        !(specStated.capacity && /^\d+(gb|tb|g)$/.test(t)) &&
        !(specStated.power && /^\d+w$/.test(t)) &&
        !(specStated.radiator && /^\d+mm$/.test(t)) &&
        !(specStated.speed && /^\d{3,5}$/.test(t)) &&
        !titleTokens.has(t),
    );
    if (extra.length > 0) continue;
    /**
     * ⑦ **候选侧**的单字母后缀也必须被标题覆盖。
     *
     * 🚨 单个字母会被 `tokenSet`（长度 ≥2）丢掉，于是 ⑥ 看不到它。实测漏网：
     * `华硕TUF GAMING B550M-PLUS` 被标到 `asus:tuf-gaming-b550m-**e**`（PLUS 与 E 是不同主板）。
     */
    const candCodes = letterCodes([p.modelKey, p.model, ...(p.aliases ?? [])].join(" "));
    const titleCompact = keyify(`${r.title} ${(f.tokens ?? []).join(" ")}`);
    if (candCodes.some((code) => !titleCompact.includes(code))) continue;
    survivors.push(p);
  }

  const uniq = [...new Map(survivors.map((p) => [p.variantKey, p])).values()];
  decisions.push({
    title: r.title,
    category: poolCategory,
    expectedVariantKey: uniq.length === 1 ? uniq[0].variantKey : null,
    why: uniq.length === 1 ? `唯一幸存者` : uniq.length === 0 ? "无候选通过全包含判据" : `${uniq.length} 条并列（歧义）`,
    survivors: uniq.slice(0, 4).map((p) => `${p.variantKey} ← ${p.model}`),
    distinctive: [...words, ...cjk],
    survivorCount: uniq.length,
    match: null,
  });
}

if (wantJsonl) {
  for (const d of decisions) {
    // 🚨 只输出**无歧义**的样本：survivorCount === 1。
    // 0 条（可能是我方噪声表不全）与 ≥2 条（真歧义）都不自动贴「应拒答」标签 ——
    // 那会把"标注规则的能力边界"伪装成"样本的真实标签"，从而污染指标。
    if (d.survivorCount !== 1) continue;
    process.stdout.write(
      JSON.stringify({
        title: d.title,
        expectedVariantKey: d.expectedVariantKey,
        provenance: "harvested",
        annotatedBy: "rule-v1",
        note: "rule-v1 唯一幸存者（严格全包含判据）",
      }) + "\n",
    );
  }
  process.exit(0);
}

const matched = decisions.filter((d) => d.survivorCount === 1).length;
const ambiguous = decisions.filter((d) => d.survivorCount > 1).length;
const none = decisions.filter((d) => d.survivorCount === 0 && !d.why.startsWith("skip:")).length;
console.log("=== rule-v1 标注建议 ===");
console.log(`总数 ${decisions.length}｜弃权（无类目/品牌）${skipped}`);
console.log(`  唯一命中（可自动标注）${matched}｜歧义 ${ambiguous}｜无候选通过 ${none}`);
console.log(`  → 正样本产出 ${matched} / 目标 ≥200`);
const byCat = {};
for (const d of decisions) {
  const c = d.category ?? "unknown";
  byCat[c] ??= { n: 0, hit: 0, reject: 0, skip: 0 };
  byCat[c].n += 1;
  if (d.why.startsWith("skip:")) byCat[c].skip += 1;
  else if (d.survivorCount === 1) byCat[c].hit += 1;
  else byCat[c].reject += 1;
}
console.log("\n按品类:");
for (const [c, s] of Object.entries(byCat)) {
  console.log(`  ${c.padEnd(12)} 唯一命中 ${String(s.hit).padStart(3)}  歧义/无候选 ${String(s.reject).padStart(3)}  弃权 ${s.skip}`);
}

// 弃权原因拆分 —— 这直接决定「能不能把标注集扩到 200」：识别不出品牌/类目的标题无从标注
const skipReasons = {};
for (const d of decisions) {
  if (!d.why.startsWith("skip:")) continue;
  skipReasons[d.why] = (skipReasons[d.why] ?? 0) + 1;
}
console.log("\n弃权原因:");
for (const [k, v] of Object.entries(skipReasons).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
console.log("\n弃权标题样例（前 12）:");
for (const d of decisions.filter((x) => x.why.startsWith("skip:")).slice(0, 12)) {
  console.log(`  [${d.why.replace("skip:", "")}] ${d.title}`);
}

if (wantDisagree) {
  const { matchByTitle } = await import(
    new URL("../packages/core/src/catalog/index.ts", import.meta.url).href
  );
  console.log("\n=== 分歧：匹配器给了 partId，但本工具判拒答 ===");
  let n = 0;
  for (const d of decisions) {
    if (d.expectedVariantKey !== null || d.why.startsWith("skip:")) continue;
    const m = matchByTitle(catalog, d.title);
    if (m.variantKey === null) continue;
    n += 1;
    if (n > 30) break;
    console.log(`\n■ ${d.title}`);
    console.log(`   本工具: 拒答（${d.why}）  区分性词=${JSON.stringify(d.distinctive)}`);
    console.log(`   匹配器: ${m.variantKey}  conf=${m.confidence}`);
    if (d.survivors.length) for (const s of d.survivors) console.log(`     幸存: ${s}`);
  }
  console.log(`\n分歧总数（前 30 条已列出）: ${n}`);
}

const rejectedIdx = argv.indexOf("--rejected");
if (rejectedIdx >= 0) {
  const n = Number.parseInt(argv[rejectedIdx + 1] ?? "20", 10);
  console.log(`\n=== 拒答抽样（前 ${n} 条）—— 用于判断「规则过严」还是「库里真没有」 ===`);
  for (const d of decisions.filter((x) => x.expectedVariantKey === null && !x.why.startsWith("skip:")).slice(0, n)) {
    console.log(`\n■ ${d.title}`);
    console.log(`   区分性词=${JSON.stringify(d.distinctive)}  原因=${d.why}`);
    for (const s of d.survivors) console.log(`     并列候选: ${s}`);
  }
}

if (reviewN > 0) {
  console.log(`\n=== 人工抽检（前 ${reviewN} 条建议命中）===`);
  for (const d of decisions.filter((x) => x.expectedVariantKey !== null).slice(0, reviewN)) {
    console.log(`\n■ ${d.title}`);
    console.log(`   → ${d.survivors[0]}`);
    console.log(`   区分性词: ${JSON.stringify(d.distinctive)}`);
  }
}
