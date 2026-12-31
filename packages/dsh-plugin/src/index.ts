/**
 * 装机辅助 DSH 插件 v3.0 薄壳。
 *
 * 只注册三个无状态确定性工具和一个可编辑默认 skill。
 * 获取网页、运行 computer use、询问用户与审批由 DSH 宿主和模型完成。
 */

import type { Context } from "@deepseek-ai/cordis";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";

import { SKILL_MARKDOWN } from "./skill.ts";
import { createAuditTool } from "./tools/audit.ts";
import { createBuildTool } from "./tools/build.ts";
import { createCompareTool } from "./tools/compare.ts";
import { PLUGIN_VERSION } from "./version.ts";

export { PLUGIN_VERSION };

export const name = "zhuangji";

export const inject = ["tools", "skills"];

export function apply(ctx: Context) {
  ctx.tools.register(createAuditTool());
  ctx.tools.register(createCompareTool());
  ctx.tools.register(createBuildTool());
  ctx.logger.info(`zhuangji activated: ${PLUGIN_VERSION}`);

  const skill: SkillRegistration = {
    name: "zhuangji",
    description:
      "装机辅助 v3.0 默认流程：用 DSH 宿主工具查资料，把观察交给 zhuangji_audit / zhuangji_compare / zhuangji_build",
    whenToUse:
      "用户提到装机、攒机、配置单、买电脑、预算配机、配置体检、配置比较或更换硬件时",
    content: SKILL_MARKDOWN,
    source: "runtime",
  };
  ctx.skills.register(skill);
}
