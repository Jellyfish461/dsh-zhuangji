/**
 * 装机辅助 DSH 插件外壳（design/11 §6；API 依据 design/16）。
 *
 * 形态照抄官方 cordis-plugin-development 模板与 dsh-tool-todo 工具插件：
 *  - 导出 name / inject / Config / apply，不混合其他导出形式
 *  - execute 不含业务逻辑：全部转发 core，插件只包一层 ContentBlock
 *
 * 已注册：audit / compare / build / verify_price / verify_spec / research_plan
 * 工具与 zhuangji skill。
 */

import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import type { Context } from "@deepseek-ai/cordis";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";
import z from "@deepseek-ai/schemastery";

import { SKILL_MARKDOWN } from "./skill.ts";
import { createAuditTool } from "./tools/audit.ts";
import { createBuildTool } from "./tools/build.ts";
import { createCompareTool } from "./tools/compare.ts";
import { createVerifyPriceTool } from "./tools/verify-price.ts";
import { createVerifySpecTool } from "./tools/verify-spec.ts";
import { createResearchPlanTool } from "./tools/research-plan.ts";
import { createFinalizeTool } from "./tools/finalize.ts";
import { PLUGIN_VERSION } from "./version.ts";

export { PLUGIN_VERSION };

/** 插件在 cordis 树中的 id（与 cordis.patch.yml 的 insert 行一致） */
export const name = "zhuangji";

/** 需要注入的服务：工具注册表（T-4.2）；skills 注册表（T-4.3 使用） */
export const inject = ["tools", "skills"];

/** 插件配置：dataRoot 由 patch 的 !!js dshHomePath('zhuangji') 注入；缺省时自行回退 */
export const Config = z.object({
  dataRoot: z.string().description("可写数据根（价格缓存等）。默认 $DSH_HOME/zhuangji"),
});

export interface ZhuangjiConfig {
  dataRoot?: string;
}

/** 插件入口（cordis 约定：apply(ctx, config)） */
export function apply(ctx: Context, config: ZhuangjiConfig) {
  const dataRoot = config.dataRoot ?? dshHomePath("zhuangji");
  ctx.logger.info(`zhuangji activated: ${PLUGIN_VERSION}（dataRoot=${dataRoot}）`);

  ctx.tools.register(createAuditTool(dataRoot));
  ctx.tools.register(createBuildTool(dataRoot));
  ctx.tools.register(createCompareTool(dataRoot));
  ctx.tools.register(createVerifyPriceTool(ctx, dataRoot));
  ctx.tools.register(createVerifySpecTool(ctx, dataRoot));
  ctx.tools.register(createResearchPlanTool(ctx));
  ctx.tools.register(createFinalizeTool(dataRoot));

  // name/description/whenToUse 是模型决定何时加载的依据；invocation/provider 由注册表补全。
  // source="runtime"：经 ctx.skills.register 注册的内存态 skill（发布版类型必填）。
  const skill: SkillRegistration = {
    name: "zhuangji",
    description: "装机配置助手：把配置单转为 Build JSON 并体检，按三层投影规范讲解结论",
    whenToUse:
      "用户提到装机/攒机/配置单/买电脑/预算配机/配置体检/换配置，或粘贴了一份硬件配置列表时",
    content: SKILL_MARKDOWN,
    source: "runtime",
  };
  ctx.skills.register(skill);
}
