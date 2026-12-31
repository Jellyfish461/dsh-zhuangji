/** 页面/原文匹配的文本规范化。匹配可以忽略排版，但不能忽略型号后缀。 */

export function normalizeQuoteText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[×✖✕]/g, "x")
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** 去掉排版分隔符后的匹配键：换行、全半角空格、连字符都不应造成假阴性。 */
export function compactQuoteText(value: string): string {
  return normalizeQuoteText(value).replace(
    /[\s\-_/·,，、:：;；|()（）[\]【】]+/g,
    "",
  );
}

export function quoteAppearsInText(text: string, quote: string): boolean {
  const haystack = compactQuoteText(text);
  const needle = compactQuoteText(quote);
  return needle.length >= 4 && haystack.includes(needle);
}

export function modelTokens(value: string): string[] {
  return (
    value
      .replace(/[™®©]/g, "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/([a-z])(\d)/g, "$1 $2")
      .replace(/(\d)([a-z])/g, "$1 $2")
      .match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? []
  );
}

const MODEL_SUFFIX_TOKENS = new Set([
  "ti",
  "super",
  "xt",
  "xtx",
  "gre",
  "pro",
  "max",
  "oc",
  "advanced",
  "vulkan",
  "duo",
]);

const CAPACITY_UNITS = new Set(["g", "gb", "t", "tb", "mb", "内存", "显存", "容量"]);

function isCapacityToken(token: string): boolean {
  return /^\d+$/.test(token) || CAPACITY_UNITS.has(token);
}

/**
 * 型号 token 之间只允许出现容量/版本片段：
 * `16G` → ["16","g"]、`1TB` → ["1","tb"]、`V2` → ["v","2"]。
 *
 * 不能像旧实现那样跳过任意 token：否则 `RX 9070 GRE 超合金` 会被当成
 * `RX 9070 超合金`，把不同型号/版本混为一谈。
 */
function isSkippableModelGap(tokens: readonly string[]): boolean {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    const next = tokens[index + 1];
    if (/^\d+$/.test(token) && next !== undefined && CAPACITY_UNITS.has(next)) {
      index += 2;
      continue;
    }
    if ((token === "v" || token === "version" || token === "ver") && next !== undefined) {
      if (/^\d+$/.test(next)) {
        index += 2;
        continue;
      }
    }
    return false;
  }
  return true;
}

/** 按顺序匹配 token；返回每个成功匹配结束后的游标位置。 */
function modelMatchEnds(
  haystack: readonly string[],
  needle: readonly string[],
): number[] {
  const ends: number[] = [];
  for (let start = 0; start < haystack.length; start += 1) {
    if (haystack[start] !== needle[0]) continue;
    let cursor = start + 1;
    let matched = true;
    for (let index = 1; index < needle.length; index += 1) {
      const token = needle[index]!;
      if (haystack[cursor] === token) {
        cursor += 1;
        continue;
      }
      let gap = cursor;
      while (gap < haystack.length && haystack[gap] !== token) gap += 1;
      if (gap >= haystack.length || !isSkippableModelGap(haystack.slice(cursor, gap))) {
        matched = false;
        break;
      }
      cursor = gap + 1;
    }
    if (matched) ends.push(cursor);
  }
  return ends;
}

/**
 * 型号 token 必须按顺序出现，但允许容量/版本 token 插在中间：
 * `瀚铠 RX9070XT 16G 超合金` 可以证明型号 `RX 9070 XT 超合金`。
 *
 * 仍保留后缀硬闸：页面写 `5070 Ti` 时，`5070` 不能通过；即使页面写成
 * `5070 16G Ti`，跳过容量 token 后仍会看到 `ti` 并拒绝。
 */
export function containsModelText(text: string, model: string): boolean {
  const haystack = modelTokens(text);
  const needle = modelTokens(model);
  if (needle.length === 0 || compactQuoteText(model).length < 4) return false;

  for (const end of modelMatchEnds(haystack, needle)) {
    let next = end;
    while (next < haystack.length && isCapacityToken(haystack[next])) next += 1;
    const suffix = haystack[next];
    if (suffix !== undefined && MODEL_SUFFIX_TOKENS.has(suffix) && !needle.includes(suffix)) {
      continue;
    }
    return true;
  }
  return false;
}

function shortModelTokenSequenceAppears(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    if (!needle.every((token, index) => haystack[start + index] === token)) continue;
    let next = start + needle.length;
    while (next < haystack.length) {
      const token = haystack[next]!;
      const following = haystack[next + 1];
      if (
        /^\d+$/.test(token) &&
        following !== undefined &&
        CAPACITY_UNITS.has(following)
      ) {
        next += 2;
        continue;
      }
      if (
        (token === "v" || token === "version" || token === "ver") &&
        following !== undefined &&
        /^\d+$/.test(following)
      ) {
        next += 2;
        continue;
      }
      break;
    }
    const suffix = haystack[next];
    if (
      suffix !== undefined &&
      (MODEL_SUFFIX_TOKENS.has(suffix) || /^\d+$/.test(suffix)) &&
      !needle.includes(suffix)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

/** 两个显式型号是否指向同一产品；允许品牌前缀与短型号，但不跳过版本后缀。 */
export function modelsMatch(left: string, right: string): boolean {
  const leftTokens = modelTokens(left);
  const rightTokens = modelTokens(right);
  if (leftTokens.length === 0 || rightTokens.length === 0) return false;
  if (
    leftTokens.length === rightTokens.length &&
    leftTokens.every((token, index) => token === rightTokens[index])
  ) {
    return true;
  }
  if (containsModelText(left, right) || containsModelText(right, left)) return true;
  const leftCompact = compactQuoteText(left);
  const rightCompact = compactQuoteText(right);
  if (
    leftCompact.length >= 2 &&
    leftCompact.length < 4 &&
    /[a-z]/.test(leftCompact)
  ) {
    return shortModelTokenSequenceAppears(rightTokens, leftTokens);
  }
  if (
    rightCompact.length >= 2 &&
    rightCompact.length < 4 &&
    /[a-z]/.test(rightCompact)
  ) {
    return shortModelTokenSequenceAppears(leftTokens, rightTokens);
  }
  return false;
}
