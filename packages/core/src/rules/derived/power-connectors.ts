/**
 * 电源接口解析（契约 v1.13 / D7）。
 *
 * `connectors` 表示电源的全部输出口。兼容性只统计 PCIe 供电口：
 *  - 主板供电 20+4pin / 24pin 与 CPU EPS 4+4pin / 8pin CPU 不参与显卡供电计数；
 *  - SATA / Molex / FDD 等外设供电也不参与；
 *  - 8pin、6+2pin、6pin 与 12VHPWR / 12V-2x6 分开计数，不能按“插头总数”相减。
 */

export interface ConnectorInventory {
  /** 可作为 8pin PCIe 供电的接口（8pin、6+2pin） */
  pcie8pin: number;
  /** 6pin PCIe 供电接口 */
  pcie6pin: number;
  /** 原生 12VHPWR / 12V-2x6 接口 */
  pcie12vhpwr: number;
  motherboard24: number;
  cpuEps: number;
  other: number;
  unknown: string[];
}

const QUANTITY_RE = /(?:\s+[x×]\s*|\s*[*×]\s*)(\d+)\s*$/i;

function emptyInventory(): ConnectorInventory {
  return {
    pcie8pin: 0,
    pcie6pin: 0,
    pcie12vhpwr: 0,
    motherboard24: 0,
    cpuEps: 0,
    other: 0,
    unknown: [],
  };
}

function normalize(raw: string): string {
  return raw.normalize("NFKC").trim().toLowerCase();
}

function isPcie8pin(token: string): boolean {
  return (
    /^(?:pcie[-\s]?e?[-\s]*)?(?:6\s*\+\s*2|8)[-\s]?pin$/.test(token) ||
    /^(?:6\s*\+\s*2|8)[-\s]?pin[-\s]?pcie$/.test(token)
  );
}

function isPcie6pin(token: string): boolean {
  return /^(?:pcie[-\s]?e?[-\s]*)?6[-\s]?pin$/.test(token);
}

function is12vhpwr(token: string): boolean {
  return /^(?:12vhpwr|12v[-\s]?2[-\s]?x[-\s]?6)$/.test(token);
}

function isMotherboard24(token: string): boolean {
  return /^(?:20\s*\+\s*4|24)[-\s]?pin$/.test(token);
}

function isCpuEps(token: string): boolean {
  return (
    /^(?:4\s*\+\s*4|8)[-\s]?pin[-\s]?(?:cpu|eps)$/.test(token) ||
    /^(?:cpu|eps)[-\s]?(?:4\s*\+\s*4|8)[-\s]?pin$/.test(token) ||
    /^4\s*\+\s*4[-\s]?pin$/.test(token)
  );
}

function isOtherPower(token: string): boolean {
  return /^(?:sata|molex|fdd|floppy)(?:[-\s]?(?:power|pin))?$/.test(token);
}

function addOne(inventory: ConnectorInventory, token: string, quantity: number): boolean {
  if (isPcie8pin(token)) {
    inventory.pcie8pin += quantity;
    return true;
  }
  if (isPcie6pin(token)) {
    inventory.pcie6pin += quantity;
    return true;
  }
  if (is12vhpwr(token)) {
    inventory.pcie12vhpwr += quantity;
    return true;
  }
  if (isMotherboard24(token)) {
    inventory.motherboard24 += quantity;
    return true;
  }
  if (isCpuEps(token)) {
    inventory.cpuEps += quantity;
    return true;
  }
  if (isOtherPower(token)) {
    inventory.other += quantity;
    return true;
  }
  return false;
}

/** 解析一组电源/显卡接口字符串；无法识别的项保留在 `unknown`，不静默当作通过。 */
export function parsePowerConnectors(values: readonly string[]): ConnectorInventory {
  const inventory = emptyInventory();
  for (const raw of values) {
    if (typeof raw !== "string" || raw.trim() === "") {
      inventory.unknown.push(String(raw));
      continue;
    }
    const normalized = normalize(raw);
    const quantityMatch = QUANTITY_RE.exec(normalized);
    const quantity = quantityMatch ? Number.parseInt(quantityMatch[1], 10) : 1;
    const token = quantityMatch
      ? normalized.slice(0, quantityMatch.index).trim()
      : normalized;
    if (quantity <= 0 || !addOne(inventory, token, quantity)) {
      inventory.unknown.push(raw);
    }
  }
  return inventory;
}

export interface PciePowerVerdict {
  status: "ok" | "insufficient" | "unknown";
  need8pin: number;
  need12vhpwr: number;
  offer8pin: number;
  offer12vhpwr: number;
  reason: string | null;
  unknownGpu: string[];
  unknownPsu: string[];
}

/**
 * 判断电源能否满足显卡 PCIe 供电。
 *
 * 12VHPWR 显卡优先使用原生 12VHPWR/12V-2x6；没有原生接口时，按随卡转接线
 * 至少需要 2 个 8pin PCIe 口。6pin 不能顶替 8pin；8pin 可以向下兼容 6pin。
 */
export function checkPciePower(
  gpuConnectors: readonly string[],
  psuConnectors: readonly string[],
): PciePowerVerdict {
  if (gpuConnectors.length === 0 || psuConnectors.length === 0) {
    return {
      status: "unknown",
      need8pin: 0,
      need12vhpwr: 0,
      offer8pin: 0,
      offer12vhpwr: 0,
      reason:
        gpuConnectors.length === 0
          ? "显卡供电接口清单为空，无法确认电源是否插得满"
          : "电源接口清单为空，无法确认 PCIe 供电是否够",
      unknownGpu: gpuConnectors.length === 0 ? ["(空清单)"] : [],
      unknownPsu: psuConnectors.length === 0 ? ["(空清单)"] : [],
    };
  }
  const gpu = parsePowerConnectors(gpuConnectors);
  const psu = parsePowerConnectors(psuConnectors);
  const base = {
    need8pin: gpu.pcie8pin,
    need12vhpwr: gpu.pcie12vhpwr,
    offer8pin: psu.pcie8pin,
    offer12vhpwr: psu.pcie12vhpwr,
    unknownGpu: gpu.unknown,
    unknownPsu: psu.unknown,
  };
  if (gpu.unknown.length > 0 || psu.unknown.length > 0) {
    return {
      ...base,
      status: "unknown",
      reason: `供电接口无法识别：显卡 ${gpu.unknown.join("、") || "无"}；电源 ${psu.unknown.join("、") || "无"}`,
    };
  }

  const uncovered12vhpwr = Math.max(0, gpu.pcie12vhpwr - psu.pcie12vhpwr);
  const need8pin = gpu.pcie8pin + uncovered12vhpwr * 2;
  if (need8pin > psu.pcie8pin) {
    return {
      ...base,
      need8pin,
      status: "insufficient",
      reason:
        `电源 PCIe 8pin 供电口不足：需要 ${need8pin} 个` +
        (uncovered12vhpwr > 0
          ? `（其中 ${uncovered12vhpwr * 2} 个用于 12VHPWR 转接）`
          : "") +
        `，电源只有 ${psu.pcie8pin} 个`,
    };
  }

  const remaining8pin = psu.pcie8pin - need8pin;
  if (gpu.pcie6pin > psu.pcie6pin + remaining8pin) {
    return {
      ...base,
      need8pin,
      status: "insufficient",
      reason:
        `电源 6pin 供电口不足：需要 ${gpu.pcie6pin} 个，` +
        `电源只有 ${psu.pcie6pin} 个 6pin，剩余 ${remaining8pin} 个 8pin 可向下兼容`,
    };
  }

  return {
    ...base,
    need8pin,
    status: "ok",
    reason: null,
  };
}
