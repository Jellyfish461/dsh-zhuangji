import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import { PLUGIN_VERSION, apply, inject, name } from "../src/index.ts";

interface ToolLike {
  name: string;
  description: string;
  execute: (
    args: unknown,
    context: unknown,
  ) => Promise<Record<string, unknown>>;
}

interface RegisteredSkill {
  name: string;
  description: string;
  content: string;
}

function setup() {
  const tools = new Map<string, ToolLike>();
  const skills: RegisteredSkill[] = [];
  const logs: string[] = [];
  const ctx = {
    tools: {
      register(tool: ToolLike) {
        tools.set(tool.name, tool);
      },
    },
    skills: {
      register(skill: RegisteredSkill) {
        skills.push(skill);
      },
    },
    logger: {
      info(message: string) {
        logs.push(message);
      },
    },
  } as unknown as Context;
  apply(ctx);
  return { tools, skills, logs };
}

describe("V3 薄插件壳", () => {
  it("只注册三个无状态工具和一个可编辑 zhuangji skill", () => {
    const { tools, skills, logs } = setup();

    expect(name).toBe("zhuangji");
    expect(inject).toEqual(["tools", "skills"]);
    expect(PLUGIN_VERSION).toBe("dsh-plugin-zhuangji@3.0.2");
    expect([...tools.keys()]).toEqual([
      "zhuangji_audit",
      "zhuangji_compare",
      "zhuangji_build",
    ]);
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      name: "zhuangji",
      description: expect.stringContaining("zhuangji_audit"),
    });
    expect(skills[0]!.content).toContain("DSH 宿主");
    expect(skills[0]!.content).not.toMatch(
      /SessionGrant|CaptureReceipt|CheckoutOffer|ActionApproval|MerchantStatement|finalId|zhuangji_session|zhuangji_capture|zhuangji_finalize/,
    );
    expect(logs).toEqual([`zhuangji activated: ${PLUGIN_VERSION}`]);
  });

  it("工具薄壳可以直接执行确定性体检，不依赖会话或隐藏状态", async () => {
    const { tools } = setup();
    const audit = tools.get("zhuangji_audit")!;
    const result = await audit.execute(
      {
        build: {
          id: "smoke",
          items: [
            {
              category: "cpu",
              quantity: 1,
              rawText: "AMD Ryzen 7 9700X",
              brand: "AMD",
              model: "Ryzen 7 9700X",
              specs: {
                socket: "AM5",
                cores: 8,
                threads: 16,
                tdpW: 120,
              },
              offers: [],
              priceCents: 150000,
              bundleId: null,
            },
          ],
        },
      },
      {},
    );

    expect(result).toMatchObject({
      ok: true,
      status: "ok",
      evidence: { contractVersion: "3.0.0" },
      data: {
        price: { knownTotalCents: 150000, totalIsComplete: true },
      },
    });
  });

  it("默认 skill 把购买或比价平台设为 F1 查询前的硬前提", () => {
    const { skills } = setup();

    expect(skills[0]!.content).toContain("**平台确认是 F1 的硬前提。**");
    expect(skills[0]!.content).toContain(
      "在任何网络检索或 computer use 操作之前，必须确认用户的购买或比价平台",
    );
  });

  it("默认 skill 要求 F1 需求确认后主动说明用 computer use 打开购物平台", () => {
    const { skills } = setup();

    expect(skills[0]!.content).toContain(
      "需求确认后，在调用任何 computer use、web 或平台查询工具之前，必须先单独发送一条纯文本回复",
    );
    expect(skills[0]!.content).toContain(
      "说明你可以用 computer use 打开用户确认的购物平台查询真实在售配置",
    );
    expect(skills[0]!.content).toContain(
      "随后优先用 computer use 查平台商品页",
    );
    expect(skills[0]!.content).toContain(
      "不得静默替代平台页面查询",
    );
    expect(skills[0]!.content).toContain(
      "这条纯文本回复不得附带任何工具调用",
    );
    expect(skills[0]!.content).toContain(
      "除非用户已明确说“直接查/开始查/继续”，否则先停下等待用户确认，再开始查询",
    );
  });

  it("默认 skill 禁止在应用授权被拒绝或超时后自动切换应用重试", () => {
    const { skills } = setup();

    expect(skills[0]!.content).toContain(
      "DSH 的应用/computer use 授权被拒绝或超时时，立即暂停并请用户接管",
    );
    expect(skills[0]!.content).toContain(
      "不得自动切换其他浏览器或应用重试",
    );
  });

  it("工具描述不暴露 v2 重型工具或回执入口", () => {
    const { tools } = setup();
    for (const tool of tools.values()) {
      expect(tool.description).not.toMatch(
        /zhuangji_session|zhuangji_capture|zhuangji_action|zhuangji_finalize|finalId|SessionGrant|CaptureReceipt|CheckoutOffer/,
      );
    }
  });
});
