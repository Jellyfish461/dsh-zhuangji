/**
 * mustClarify：型号未识别项的「先问清楚」清单（20 号文档 §3.5 要求 3）。
 * 话术面向小白，可直接复制给卖家。
 *
 * 两类都要问（P5：不静默跳过）：
 *  - `partId === null`：配置单/模型未给出型号
 *  - `partId` 非空但在型号库中查不到（陈旧 ID、库更新、模型编造的 ID）——
 *    此时也**必须**问清楚，绝不能当作「已识别」静默通过
 */

import type { Build, Category, MustClarifyItem, ResolvedParts } from "../model/index.ts";

const ASK_SELLER: Partial<Record<Category, string>> = {
  psu: "请提供电源的具体品牌与型号（用于核对原生接口与用料，例如：海韵 FOCUS GX-850）",
  memory:
    "请提供内存的频率、容量组成（如 2×16GB）和是否套装（例如：十铨 XTREEM DDR5 8200 48GB（2×24GB）套装）",
  gpu: "请提供显卡的品牌、具体系列（如魔刃/金属大师）和显存容量",
  cpu: "请提供 CPU 的具体型号（例如：AMD Ryzen 7 9800X3D）",
  motherboard: "请提供主板的具体品牌和型号（例如：微星 MPG X870E CARBON WIFI）",
  storage: "请提供硬盘的具体型号和容量（例如：致态 TiPro9000 2TB）",
  cooler: "请提供散热器的具体型号，以及是风冷还是水冷、冷排大小",
  case: "请提供机箱的具体型号",
  monitor: "请提供显示器的具体型号、尺寸、分辨率和刷新率",
  keyboard_mouse: "请提供键盘鼠标的具体型号",
};

/**
 * 「型号库没收录」时要向卖家确认的**关键参数**（按判定需要排序）。
 *
 * 🚨 与 `ASK_SELLER` 的区别：`ASK_SELLER` 用于**真的没写型号**；
 * 这段用于**用户写了型号、只是库里没有**——此时再让用户"提供型号"等于没看懂他的话。
 */
const ASK_FIELDS: Partial<Record<Category, string>> = {
  cpu: "插槽（如 LGA1700 / AM5）、核心/线程数、标称功耗（TDP）",
  motherboard: "板型（ATX / M-ATX / ITX）、内存代数（DDR4 / DDR5）、M.2 数量",
  gpu: "长度、厚度（占几槽）、供电接口（8pin ×几 / 12V-2x6）、功耗",
  memory: "代数（DDR4 / DDR5）、容量组成（几根 × 每根多少 GB）、频率、时序",
  storage: "接口（NVMe / SATA）、PCIe 版本、容量",
  psu: "额定功率、80Plus 等级、显卡供电接口",
  cooler: "风冷还是水冷、高度或冷排尺寸、支持插槽、解热能力（W）",
  case: "支持的板型、显卡限长、散热器限高、冷排支持",
  monitor: "尺寸、分辨率、刷新率、接口",
  keyboard_mouse: "有线/无线、接口",
};

const DEFAULT_ASK = "请提供该项的具体品牌和型号";

/**
 * 把「我们已经从原文读到的规格」写成一句人话，拼进追问话术。
 *
 * 🚨 为什么需要（2026-10-19 实测）：用户明明写了「海韵FOCUS GX-850」，
 * 插件却回「只写『金牌 750W』无法判断…请提供型号」——因为追问是按品类套模板的，
 * 没有区分「没写型号」和「写了但库里没有 / 变体含糊」。这会让用户觉得插件没看懂他的话。
 * 正确做法：先承认读到了什么，再问缺的那一项。
 */
function describeDeclared(declared: NonNullable<Build["items"][number]["declared"]>): string {
  const d = declared as Record<string, unknown>;
  const parts: string[] = [];
  const num = (k: string): number | null => (typeof d[k] === "number" ? (d[k] as number) : null);
  const str = (k: string): string | null => (typeof d[k] === "string" ? (d[k] as string) : null);

  const watt = num("wattageW");
  if (watt !== null) parts.push(`${watt}W`);
  const chipset = str("chipset");
  if (chipset !== null) parts.push(chipset.toUpperCase());
  const vram = num("vramGb");
  if (vram !== null) parts.push(`${vram}GB 显存`);
  const memType = str("memoryType");
  if (memType !== null) parts.push(memType);
  const speed = num("speedMts");
  if (speed !== null) parts.push(`${speed}MT/s`);
  const capacity = num("totalCapacityGb") ?? num("capacityGb");
  if (capacity !== null) parts.push(`${capacity}GB`);
  const coolerType = str("type");
  if (coolerType === "aio") parts.push("水冷");
  if (coolerType === "air") parts.push("风冷");
  const rad = num("radiatorSizeMm");
  if (rad !== null) parts.push(`${rad}mm 冷排`);
  return parts.join("、");
}

/**
 * 原文里是否真的写了一个「型号」。
 *
 * 🚨 不能只用 `rawText` 非空来判断：用户写「金牌电源」也是非空，但那不是型号。
 * 判据：同时出现 ASCII 字母与数字（`B760M-F` / `DT650` / `i5-14490F` / `RTX 5060 Ti`）。
 * 纯中文描述（「金牌电源」「某品牌内存」）仍然按「没写型号」处理。
 */
function looksLikeModel(rawText: string): boolean {
  return /[a-z]/i.test(rawText) && /\d/.test(rawText);
}

/** partId 为空或无法解析 → 产出 mustClarify（含 askSeller 话术） */
export function buildMustClarify(build: Build, resolved: ResolvedParts): MustClarifyItem[] {
  const out: MustClarifyItem[] = [];
  build.items.forEach((it, i) => {
    const unmatched = it.partId === null;
    if (!unmatched && resolved.byItemIndex[i] !== null) return; // 已解析，无需问
    const base = ASK_SELLER[it.category] ?? DEFAULT_ASK;
    const fields = ASK_FIELDS[it.category] ?? "完整型号与关键规格";
    const known = it.declared ? describeDeclared(it.declared) : "";
    const hasProvidedModel = !it.rawText.startsWith("（原文缺失") && looksLikeModel(it.rawText);
    out.push({
      itemIndex: i,
      rawText: it.rawText,
      reason: unmatched
        ? hasProvidedModel
          ? `未提供官方参数「${it.rawText}」，已用原文写明的参数体检；未写明的规格无法判定`
          : `该项没有写明具体型号（原文：「${it.rawText}」），无法进行兼容性与规格体检`
        : `该项的型号标识（partId=${it.partId}）无法核实（插件不随包型号库），规格无法确认（原文：「${it.rawText}」）`,
      askSeller:
        known !== ""
          ? `已从原文读到：${known}。还需要：${fields}（需官网规格页或卖家确认）。`
          : hasProvidedModel
            ? `配置单写的是「${it.rawText}」，未提供官方参数。请卖家确认：${fields}。`
            : base,
    });
  });
  return out;
}
