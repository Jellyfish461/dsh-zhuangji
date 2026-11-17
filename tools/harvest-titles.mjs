/**
 * T-2.3 标题采集：从 ZOL 产品库列表页抓真实商品标题（只抓列表页，遵守合规 C1：URL 不含 ?/=）。
 *
 * 用法：node tools/harvest-titles.mjs [--offline]
 * 产出：fixtures/titles/raw-harvested.jsonl（{title, sourceUrl, fetchedAt} 逐行）
 *
 * 说明：
 *  - 列表页为 GBK，需 iconv 解码（无 iconv 时用 TextDecoder 兜底）
 *  - **只采集，不标注**：标注（expectedVariantKey）由人核对 catalog 后写入 titles.jsonl
 *  - 采集间隔 ≥ 2s（礼貌抓取，不做站点遍历）
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = path.join(ROOT, "fixtures", "titles");
const OUT = path.join(OUT_DIR, "raw-harvested.jsonl");

const PAGES = [
  ["gpu", "https://detail.zol.com.cn/vga/"],
  ["cpu", "https://detail.zol.com.cn/cpu/"],
  ["storage", "https://detail.zol.com.cn/solid_state_drive/"],
  ["memory", "https://detail.zol.com.cn/memory/"],
  ["psu", "https://detail.zol.com.cn/power/"],
  ["cooler", "https://detail.zol.com.cn/cooling_product/"],
  ["case", "https://detail.zol.com.cn/case/"],
  ["motherboard", "https://detail.zol.com.cn/motherboard/"],
];

function decode(buf) {
  // ZOL 列表页为 GBK；用 Node 的 TextDecoder 解码（避免依赖系统 iconv）
  try {
    return new TextDecoder("gbk").decode(buf);
  } catch {
    return buf.toString("utf8");
  }
}

function fetchHtml(url) {
  const out = execFileSync("curl", ["-sSL", "--fail", "--max-time", "30", url], { maxBuffer: 32 * 1024 * 1024 });
  return decode(out);
}

/** 产品标题过滤：必须含**型号特征**（数字/接口词/硬件关键词），排除导航菜单项 */
const PRODUCT_HINTS =
  /(rtx|gtx|rx\s?\d|arc|ddr[45]|ssd|nvme|m\.2|pcie|sata|80plus|80\s?plus|atx|电源|机箱|散热|水冷|风冷|冷排|主板|内存|显卡|处理器|固态|硬盘|\d)/i;
const NAV_LABELS =
  /^(通讯产品|平板产品|台式整机|相机摄像机|数码产品|智能家居|智能穿戴|装机硬件|硬件外设|扩展配件|更多|全部|首页|排行榜|产品报价|论坛|经销商|ZOL.*)$/;

function extractTitles(html) {
  const found = new Set();
  // ZOL 产品列表的标题在两处：产品图 alt="标题"（实测主用）、以及 <h3 ...><a ...>标题</a>
  for (const re of [/alt="([^"]{4,140})"/g, /<h3[^>]*>\s*<a[^>]*>([^<]{4,140})<\/a>/g]) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const t = m[1].replace(/\s+/g, " ").trim();
      if (t.length >= 4 && PRODUCT_HINTS.test(t) && !NAV_LABELS.test(t)) found.add(t);
    }
  }
  return [...found];
}

const offline = process.argv.includes("--offline");
if (offline && !existsSync(OUT)) {
  console.error("--offline 但尚无采集结果；先联网跑一次");
  process.exit(1);
}

if (!offline) {
  mkdirSync(OUT_DIR, { recursive: true });
  const rows = [];
  const fetchedAt = new Date().toISOString();
  for (const [category, url] of PAGES) {
    try {
      const html = fetchHtml(url);
      const titles = [...new Set(extractTitles(html))];
      for (const title of titles) rows.push({ title, category, sourceUrl: url, fetchedAt });
      console.log(`${category.padEnd(12)} ${titles.length} 条`);
      execFileSync("node", ["-e", "setTimeout(()=>{},2000)"]); // 礼貌间隔
    } catch (e) {
      console.error(`${category} 采集失败：${String(e).slice(0, 120)}`);
    }
  }
  writeFileSync(OUT, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`\n共 ${rows.length} 条 → ${path.relative(ROOT, OUT)}`);
} else {
  const rows = readFileSync(OUT, "utf8").split("\n").filter(Boolean);
  console.log(`已有采集结果 ${rows.length} 条：${path.relative(ROOT, OUT)}`);
}
