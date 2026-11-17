/**
 * 证据工具共用的 DSH 页面抓取适配。
 *
 * web_fetch 的返回值是宿主类型；这里统一做运行时防卫并得到可用于确定性校验的
 * URL、标题和正文，避免价格与规格工具各自复制一套抓取协议。
 */

import type { Context } from "@deepseek-ai/cordis";
import { extractHtmlTitle } from "core";

export interface ReadablePage {
  url: string;
  title: string | null;
  text: string;
  html: string | null;
}

const PAGE_CACHE_TTL_MS = 5 * 60 * 1000;
const PAGE_CACHE_MAX_ENTRIES = 200;
const pageCache = new Map<
  string,
  {
    expiresAt: number;
    result: { ok: true; page: ReadablePage } | { ok: false; reason: string };
  }
>();

type WebFetchLike = {
  execute: (args: unknown, exec: unknown) => unknown;
  output?: {
    render?: (args: unknown, value: unknown) => unknown;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstHeading(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const match = /^#{1,3}\s+(.+)$/.exec(line.trim());
    if (match) return match[1].trim();
  }
  return null;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function renderToolOutput(
  def: { output?: { render?: (args: unknown, value: unknown) => unknown } },
  args: unknown,
  value: unknown,
): string {
  const blocks = def.output?.render?.(args, value);
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((block) => (isRecord(block) && typeof block.text === "string" ? block.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

async function fetchUncachedPage(
  ctx: Context,
  exec: unknown,
  url: string,
): Promise<{ ok: true; page: ReadablePage } | { ok: false; reason: string }> {
  const webFetch = ctx.tools.get("web_fetch", (exec as { agent?: unknown })?.agent as never) as
    WebFetchLike | undefined;
  if (!webFetch) {
    return { ok: false, reason: "当前会话没有可用的 web_fetch 工具，无法抓取证据页" };
  }

  let fetched: unknown;
  try {
    fetched = await webFetch.execute({ url }, exec);
  } catch (error) {
    return {
      ok: false,
      reason: `抓取页面失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (
    !isRecord(fetched) ||
    typeof fetched.statusCode !== "number" ||
    fetched.statusCode < 200 ||
    fetched.statusCode >= 300
  ) {
    return {
      ok: false,
      reason: `页面抓取失败或 HTTP 状态异常（${String(
        isRecord(fetched) ? (fetched.statusCode ?? "无") : "无",
      )}）`,
    };
  }
  if (
    !isRecord(fetched.body) ||
    (fetched.body.kind !== "html" && fetched.body.kind !== "text") ||
    typeof fetched.body.content !== "string" ||
    fetched.body.content.trim() === ""
  ) {
    return { ok: false, reason: "页面没有可读正文，不能签发证据回执" };
  }

  const html = fetched.body.kind === "html" ? fetched.body.content : null;
  const text =
    renderToolOutput(webFetch, { url }, fetched) ||
    (html !== null ? stripHtml(html) : fetched.body.content);
  const title = (html !== null ? extractHtmlTitle(html) : null) ?? firstHeading(text);

  return {
    ok: true,
    page: {
      url: typeof fetched.url === "string" ? fetched.url : url,
      title,
      text,
      html,
    },
  };
}

/**
 * 同一会话对同一 URL 的抓取合并/短缓存。
 *
 * 批量核查时一个型号页可能被多个部件或多次重试引用；重复抓取既慢又容易触发
 * 站点限流。缓存只保留成功结果 5 分钟，且按会话隔离，不跨会话共享登录态。
 */
export async function fetchReadablePage(
  ctx: Context,
  exec: unknown,
  url: string,
): Promise<{ ok: true; page: ReadablePage } | { ok: false; reason: string }> {
  const agent = (exec as { agent?: { id?: unknown } } | undefined)?.agent?.id;
  const scope = typeof agent === "string" ? agent : "anonymous";
  const key = `${scope}\u0000${url}`;
  const cached = pageCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  const result = await fetchUncachedPage(ctx, exec, url);
  if (result.ok) {
    if (pageCache.size >= PAGE_CACHE_MAX_ENTRIES) {
      const oldest = pageCache.keys().next().value;
      if (oldest !== undefined) pageCache.delete(oldest);
    }
    pageCache.set(key, { expiresAt: Date.now() + PAGE_CACHE_TTL_MS, result });
  }
  return result;
}
