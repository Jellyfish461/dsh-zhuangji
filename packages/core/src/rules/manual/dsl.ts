/**
 * 手工知识规则的受限 DSL（T-1.8）。
 *
 * ## 为什么需要这个文件
 *
 * 契约 §7.2 的 `ManualRule.check` 注释写「判定表达式，受限 DSL，**见 12 号文档**」，
 * 但 `design/12` 现已是「配置生成算法设计」（F1）——**那份 DSL 规范从未撰写**。
 * 这是契约的一个悬空引用（已在交付说明中报出）。本文件即为该 DSL 的落地实现与规范。
 *
 * ## 为什么是「受限」DSL 而不是 `eval` / 完整表达式语言
 *
 * | 方案 | 问题 |
 * |---|---|
 * | `new Function(check)` / `eval` | 规则文件变成可执行代码 → 注入面；且无法静态校验 |
 * | 完整表达式语言（带函数调用/算术） | 需要写更多解析与运行时，且规则一旦能算，就会有人拿它做派生规则该做的事（违反 P3） |
 * | **本 DSL** | 只够表达「字段谓词 + 逻辑组合」，**不能计算**——这正是手工知识规则该有的边界 |
 *
 * ## 语法
 *
 * ```
 * expr       := or
 * or         := and ('or' and)*
 * and        := unary ('and' unary)*
 * unary      := 'not' unary | primary
 * primary    := '(' expr ')' | predicate
 * predicate  := path 'exists'
 *             | path 'missing'
 *             | path ('==' | '!=' | '>=' | '<=' | '>' | '<') literal
 *             | path 'in' list
 *             | path 'contains' literal          // 数组元素**精确相等**
 *             | path 'containsAny' list
 *             | path 'containsAll' list
 *             | path 'containsLike' list         // 数组元素**含该子串**（见下）
 * path       := ident ('.' ident)*        // 如 gpu.powerConnectors
 * literal    := number | string | true | false | null
 * list       := '[' (literal (',' literal)*)? ']'
 * ```
 *
 * **示例**（T-4.6 的 12V-2x6 转接风险）：
 * ```
 * gpu.powerConnectors containsLike ['12V-2x6', '12VHPWR']
 *   and not (psu.connectors containsLike ['12V-2x6', '12VHPWR'])
 * ```
 *
 * ### 🚨 为什么需要 `containsLike`（实测驱动，不是设计洁癖）
 *
 * 型号库里的接口值是 **`"12VHPWR x 1"` / `"8pin x 2"` 这种「类型 + 数量」格式**（实测取值见下），
 * 所以「这电源有没有原生 12V-2x6」**不能**用精确相等判定 —— `contains "12VHPWR"` 永远为假。
 *
 * 实测 `psu.connectors`：`12VHPWR x 1|2|3`、`8pin x 1…18`、`EPS8pin x 1…4`
 * 实测 `gpu.powerConnectors`：`12V-2x6 x 1|2`、`8pin x 1…4`、`6pin x 1|2`
 *
 * 故提供两个层次的数组判定：
 *  - `contains` / `containsAny` / `containsAll` —— **精确相等**（语义明确，优先使用）
 *  - `containsLike` —— **子串包含**（为上述「类型 + 数量」格式而设，是有意为之的宽松匹配）
 *
 * ## 路径解析约定
 *
 * `{品类简称}.{字段}` —— 与 `report/gaps.ts` 的 `requires` 路径同构（`SHORT_TO_CATEGORY`）：
 * 简称取 `cpu/mb/mem/gpu/psu/cooler/case/storage`。
 * 取值顺序与 `gaps.ts` 一致：**先 `specs`，后 `Part` 自身字段**（如 `gpu.variantKey`）。
 *
 * ## 缺值语义（P5）
 *
 * - 路径不存在或值为 `null` → 谓词求值为 `false`（**不抛错、不猜**）
 * - `exists` = 非 `null`/`undefined` 且**非空数组**（与 catalog 的 `[req]` 语义一致）
 * - 类型不匹配（如对数组用 `>`）→ `false`；**排序比较的字面量类型在加载期静态校验**
 */

import type { PlatformTable, ResolvedParts } from "../../model/index.ts";

/** DSL 字面量 */
export type DslLiteral = string | number | boolean | null;

export type DslNode =
  | { k: "or"; l: DslNode; r: DslNode }
  | { k: "and"; l: DslNode; r: DslNode }
  | { k: "not"; x: DslNode }
  | { k: "cmp"; op: "==" | "!=" | ">=" | "<=" | ">" | "<"; path: string; lit: DslLiteral }
  | { k: "in"; path: string; list: DslLiteral[] }
  | { k: "contains"; path: string; lit: DslLiteral }
  | { k: "containsAny"; path: string; list: DslLiteral[] }
  | { k: "containsAll"; path: string; list: DslLiteral[] }
  | { k: "containsLike"; path: string; list: DslLiteral[] }
  | { k: "exists"; path: string }
  | { k: "missing"; path: string };

export class DslError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DslError";
  }
}

// ------------------------------------------------------------------ 词法

type TokKind = "ident" | "str" | "num" | "op" | "punct";
interface Tok {
  kind: TokKind;
  /** 原值（ident/op/punct）或已解析的值（str/num） */
  text: string;
  value?: DslLiteral;
}

const ORDER_OPS = new Set([">=", "<=", ">", "<"]);
const EQUALITY_OPS = new Set(["==", "!="]);
const PUNCT = new Set(["(", ")", "[", "]", ","]);

function isIdentStart(c: string): boolean {
  return /[A-Za-z_$]/.test(c);
}
function isIdentPart(c: string): boolean {
  return /[A-Za-z0-9_.$]/.test(c);
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    // 字符串：单引号或双引号，不支持转义（规则里的型号名不含引号；要含引号用另一种引号包裹）
    if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new DslError(`字符串未闭合（位置 ${i}）：${src.slice(i, i + 20)}`);
      out.push({ kind: "str", text: src.slice(i, end + 1), value: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (PUNCT.has(c)) {
      out.push({ kind: "punct", text: c });
      i += 1;
      continue;
    }
    // 比较运算符
    const two = src.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === ">=" || two === "<=") {
      out.push({ kind: "op", text: two });
      i += 2;
      continue;
    }
    if (c === ">" || c === "<") {
      out.push({ kind: "op", text: c });
      i += 1;
      continue;
    }
    // 数字（含负号，仅当后面紧跟数字）
    if (/[0-9]/.test(c) || (c === "-" && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^-?\d+(\.\d+)?/.exec(src.slice(i));
      if (!m) throw new DslError(`数字解析失败（位置 ${i}）`);
      out.push({ kind: "num", text: m[0], value: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < src.length && isIdentPart(src[j] as string)) j += 1;
      out.push({ kind: "ident", text: src.slice(i, j) });
      i = j;
      continue;
    }
    throw new DslError(`无法识别的字符 ${JSON.stringify(c)}（位置 ${i}）`);
  }
  return out;
}

// ------------------------------------------------------------------ 语法

class Parser {
  private pos = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  private next(): Tok | undefined {
    const t = this.toks[this.pos];
    this.pos += 1;
    return t;
  }
  /** 当前 token 是否为指定关键字（ident 且文本相等） */
  private atKeyword(kw: string): boolean {
    const t = this.peek();
    return t !== undefined && t.kind === "ident" && t.text === kw;
  }
  private eatKeyword(kw: string): boolean {
    if (this.atKeyword(kw)) {
      this.pos += 1;
      return true;
    }
    return false;
  }
  private expectPunct(p: string): void {
    const t = this.next();
    if (!t || t.kind !== "punct" || t.text !== p) {
      throw new DslError(`期望 ${p}，实际 ${t ? JSON.stringify(t.text) : "表达式结束"}`);
    }
  }

  parse(): DslNode {
    const node = this.parseOr();
    const t = this.peek();
    if (t !== undefined) throw new DslError(`表达式末尾有多余内容：${JSON.stringify(t.text)}`);
    return node;
  }

  private parseOr(): DslNode {
    let l = this.parseAnd();
    while (this.eatKeyword("or")) l = { k: "or", l, r: this.parseAnd() };
    return l;
  }

  private parseAnd(): DslNode {
    let l = this.parseUnary();
    while (this.eatKeyword("and")) l = { k: "and", l, r: this.parseUnary() };
    return l;
  }

  private parseUnary(): DslNode {
    if (this.eatKeyword("not")) return { k: "not", x: this.parseUnary() };
    return this.parsePrimary();
  }

  private parsePrimary(): DslNode {
    const t = this.peek();
    if (t !== undefined && t.kind === "punct" && t.text === "(") {
      this.pos += 1;
      const inner = this.parseOr();
      this.expectPunct(")");
      return inner;
    }
    return this.parsePredicate();
  }

  private parsePredicate(): DslNode {
    const pathTok = this.next();
    if (!pathTok || pathTok.kind !== "ident") {
      throw new DslError(`期望字段路径，实际 ${pathTok ? JSON.stringify(pathTok.text) : "表达式结束"}`);
    }
    const path = pathTok.text;
    const op = this.next();
    if (!op) throw new DslError(`字段 ${path} 后缺少判定操作符`);

    if (op.kind === "ident") {
      switch (op.text) {
        case "exists":
          return { k: "exists", path };
        case "missing":
          return { k: "missing", path };
        case "in":
          return { k: "in", path, list: this.parseList() };
        case "contains":
          return { k: "contains", path, lit: this.parseLiteral() };
        case "containsAny":
          return { k: "containsAny", path, list: this.parseList() };
        case "containsAll":
          return { k: "containsAll", path, list: this.parseList() };
        case "containsLike":
          return { k: "containsLike", path, list: this.parseList() };
        default:
          throw new DslError(`字段 ${path} 后的操作符无法识别：${op.text}`);
      }
    }
    if (op.kind === "op") {
      if (ORDER_OPS.has(op.text)) {
        const lit = this.parseLiteral();
        if (typeof lit !== "number") {
          throw new DslError(`${path} ${op.text} 的右值必须是数字（排序比较不支持字符串/数组）`);
        }
        return { k: "cmp", op: op.text as ">=" | "<=" | ">" | "<", path, lit };
      }
      if (EQUALITY_OPS.has(op.text)) {
        return { k: "cmp", op: op.text as "==" | "!=", path, lit: this.parseLiteral() };
      }
    }
    throw new DslError(`字段 ${path} 后的操作符无法识别：${JSON.stringify(op.text)}`);
  }

  private parseLiteral(): DslLiteral {
    const t = this.next();
    if (!t) throw new DslError("期望字面量，表达式已结束");
    if (t.kind === "str" || t.kind === "num") return t.value as DslLiteral;
    if (t.kind === "ident") {
      if (t.text === "true") return true;
      if (t.text === "false") return false;
      if (t.text === "null") return null;
    }
    throw new DslError(`期望字面量（数字/字符串/true/false/null），实际 ${JSON.stringify(t.text)}`);
  }

  private parseList(): DslLiteral[] {
    this.expectPunct("[");
    const out: DslLiteral[] = [];
    const t = this.peek();
    if (t !== undefined && t.kind === "punct" && t.text === "]") {
      this.pos += 1;
      return out;
    }
    for (;;) {
      out.push(this.parseLiteral());
      const n = this.peek();
      if (n !== undefined && n.kind === "punct" && n.text === ",") {
        this.pos += 1;
        continue;
      }
      break;
    }
    this.expectPunct("]");
    return out;
  }
}

/** 解析 `check` 表达式；语法错误抛 `DslError`（加载期即失败，不留到运行期） */
export function parseDsl(src: string): DslNode {
  if (typeof src !== "string" || src.trim() === "") throw new DslError("check 表达式为空");
  return new Parser(tokenize(src)).parse();
}

// ------------------------------------------------------------------ 路径解析

/** 品类简称 → 契约品类名（与 report/gaps.ts 的 SHORT_TO_CATEGORY 同构） */
const SHORT_TO_CATEGORY: Record<string, string> = {
  cpu: "cpu",
  mb: "motherboard",
  mem: "memory",
  gpu: "gpu",
  psu: "psu",
  cooler: "cooler",
  case: "case",
  storage: "storage",
};

/**
 * 解析字段路径 → 值。
 *
 * 取值顺序：**先 `specs`，后 `Part` 自身字段**（与 `gaps.ts` 的既有行为一致）。
 * 路径无效（品类简称不认识 / 型号未匹配 / 字段不存在）→ `undefined`，由谓词按 `false` 处理。
 *
 */
export function resolvePath(path: string, parts: ResolvedParts, platformTable?: PlatformTable): unknown {
  const dot = path.indexOf(".");
  if (dot <= 0) return undefined;
  const short = path.slice(0, dot);
  const rest = path.slice(dot + 1);

  // 平台知识表路径：platform.<平台>.<键>（T-1.7）
  if (short === "platform") {
    if (!platformTable) return undefined;
    const dot2 = rest.indexOf(".");
    if (dot2 <= 0) return undefined;
    const platform = rest.slice(0, dot2);
    const key = rest.slice(dot2 + 1);
    const entries = platformTable.platforms[platform];
    if (!entries) return undefined;
    return entries[key];
  }

  const category = SHORT_TO_CATEGORY[short];
  if (category === undefined) return undefined;

  const part = parts.byCategory[category as keyof typeof parts.byCategory];
  if (!part) return undefined;

  // 显式 specs 前缀：gpu.specs.powerConnectors
  const field = rest.startsWith("specs.") ? rest.slice("specs.".length) : rest;
  const specs = part.specs as unknown as Record<string, unknown>;
  if (specs[field] !== undefined) return specs[field];
  // 回退到 Part 自身字段（variantKey / lifecycle / releaseYear …）
  return (part as unknown as Record<string, unknown>)[field];
}

/** 收集表达式引用到的全部品类（用于推导 `subjectItemIndexes`） */
export function categoriesIn(node: DslNode): Set<string> {
  const out = new Set<string>();
  const walk = (n: DslNode): void => {
    switch (n.k) {
      case "or":
      case "and":
        walk(n.l);
        walk(n.r);
        return;
      case "not":
        walk(n.x);
        return;
      default: {
        const dot = n.path.indexOf(".");
        if (dot > 0) {
          const category = SHORT_TO_CATEGORY[n.path.slice(0, dot)];
          if (category !== undefined) out.add(category);
        }
      }
    }
  };
  walk(node);
  return out;
}

// ------------------------------------------------------------------ 求值

/** `exists` 语义：非 null/undefined，且非空数组（与 catalog 的 [req] 判定一致） */
function isPresent(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** 数组包含判定：逐元素宽松相等（数字/字符串/布尔） */
function arrayContains(arr: readonly unknown[], lit: DslLiteral): boolean {
  return arr.some((x) => looseEq(x, lit));
}

function looseEq(a: unknown, b: DslLiteral): boolean {
  if (a === b) return true;
  // 数字与数字字符串不互等（避免 "750" == 750 这类隐式转换掩盖数据问题）
  return false;
}

/**
 * 求值。**任何类型不匹配/缺值都返回 `false`，绝不抛错**——
 * 规则不该因为某份配置数据不全而让整个体检失败（P5：缺值走缺口记账，不走崩溃）。
 */
export function evaluateDsl(node: DslNode, parts: ResolvedParts, platformTable?: PlatformTable): boolean {
  switch (node.k) {
    case "or":
      return evaluateDsl(node.l, parts, platformTable) || evaluateDsl(node.r, parts, platformTable);
    case "and":
      return evaluateDsl(node.l, parts, platformTable) && evaluateDsl(node.r, parts, platformTable);
    case "not":
      return !evaluateDsl(node.x, parts, platformTable);

    case "exists":
      return isPresent(resolvePath(node.path, parts, platformTable));
    case "missing":
      return !isPresent(resolvePath(node.path, parts, platformTable));

    case "cmp": {
      const v = resolvePath(node.path, parts, platformTable);
      if (v === null || v === undefined) return false;
      if (node.op === "==") return looseEq(v, node.lit);
      if (node.op === "!=") return isPresent(v) && !looseEq(v, node.lit);
      // 排序比较只对数字（加载期已静态校验字面量为数字）
      if (typeof v !== "number" || typeof node.lit !== "number") return false;
      switch (node.op) {
        case ">=":
          return v >= node.lit;
        case "<=":
          return v <= node.lit;
        case ">":
          return v > node.lit;
        case "<":
          return v < node.lit;
      }
      return false;
    }

    case "in": {
      const v = resolvePath(node.path, parts, platformTable);
      if (v === null || v === undefined) return false;
      return node.list.some((lit) => looseEq(v, lit));
    }

    case "contains": {
      const v = resolvePath(node.path, parts, platformTable);
      if (!Array.isArray(v)) return false;
      return arrayContains(v, node.lit);
    }
    case "containsAny": {
      const v = resolvePath(node.path, parts, platformTable);
      if (!Array.isArray(v)) return false;
      return node.list.some((lit) => arrayContains(v, lit));
    }
    case "containsAll": {
      const v = resolvePath(node.path, parts, platformTable);
      if (!Array.isArray(v)) return false;
      return node.list.every((lit) => arrayContains(v, lit));
    }
    case "containsLike": {
      // 子串匹配：为「类型 + 数量」格式（"12VHPWR x 1"）与带前缀的字符串（"AMD B650"）而设
      const v = resolvePath(node.path, parts, platformTable);
      // 字符串字段：直接做子串包含
      if (typeof v === "string") {
        return node.list.some((lit) => typeof lit === "string" && v.includes(lit));
      }
      if (!Array.isArray(v)) return false;
      return node.list.some((lit) =>
        v.some((x) => typeof x === "string" && typeof lit === "string" && x.includes(lit)),
      );
    }
  }
}

// ------------------------------------------------------------------ when（声明式适用条件）

/** `$exists` / `$missing` 哨兵（用 `$` 前缀避免与真实字符串取值冲突） */
export const WHEN_EXISTS = "$exists";
export const WHEN_MISSING = "$missing";

/**
 * 求值 `when`（契约 §7.2 的 `Record<string, unknown>`）：**多个键之间是 AND**。
 *
 * 每个键是一条字段路径，值可以是：
 *  - 标量 → 相等
 *  - 数组 → 成员（`in`）
 *  - `"$exists"` / `"$missing"` → 存在性
 *
 * 键名不合规（如不含 `.`）→ 加载期报错，不在运行期静默跳过。
 */
export function evaluateWhen(
  when: Record<string, unknown>,
  parts: ResolvedParts,
  platformTable?: PlatformTable,
): boolean {
  for (const [path, expected] of Object.entries(when)) {
    const v = resolvePath(path, parts, platformTable);
    if (expected === WHEN_EXISTS) {
      if (!isPresent(v)) return false;
      continue;
    }
    if (expected === WHEN_MISSING) {
      if (isPresent(v)) return false;
      continue;
    }
    if (Array.isArray(expected)) {
      if (!isPresent(v) || !expected.some((lit) => looseEq(v, lit as DslLiteral))) return false;
      continue;
    }
    if (!looseEq(v, expected as DslLiteral)) return false;
  }
  return true;
}

/** 收集 `when` 引用到的品类（与 `categoriesIn` 合并，用于推导 subjectItemIndexes） */
export function categoriesInWhen(when: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  for (const path of Object.keys(when)) {
    const dot = path.indexOf(".");
    if (dot > 0) {
      const category = SHORT_TO_CATEGORY[path.slice(0, dot)];
      if (category !== undefined) out.add(category);
    }
  }
  return out;
}
