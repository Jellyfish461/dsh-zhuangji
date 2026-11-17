# dsh-plugin-zhuangji —— 装机辅助 DSH 插件

帮不懂硬件的人快速定下一台电脑的配置：**F3 配置体检 · F2 配置比较 · F1 按预算生成**。

本包是**薄壳**：所有事实性判断（兼容性 / 功率 / 尺寸）都由 `core` 包的确定性规则计算，插件只负责注册工具与 skill、渲染文本。F3 不查价格；F1 只使用联网或用户返回的当前价，不做品牌评分，数据缺失如实说“未获取”。

## 当前形态（v1.6.0）

| 组件 | 状态 |
|---|---|
| `zhuangji_audit` 工具（F3 体检） | ✅ 已注册，转发 `core.auditBuild`，结论层 `ContentBlock` 渲染 |
| `zhuangji_compare` 工具（F2 比较） | ✅ 已注册，逐件 Diff、条件推荐、升级路径与风险提示 |
| `zhuangji_build` 工具（F1 生成） | ✅ 已注册，联网候选 → 锚件 → 兼容硬剪 → 预算收敛 → 1–3 档 |
| `zhuangji_verify_price` 工具（价格复验） | ✅ 已注册，重新抓页并签发 1 小时一次性价格回执 |
| `zhuangji_verify_spec` 工具（规格复验） | ✅ 已注册，重新抓页并签发 1 小时规格回执 |
| `zhuangji_research_plan` 工具（自动搜索） | ✅ 多套配置按型号去重，自动执行 `web_search` 并返回官网/媒体来源 |
| `zhuangji` skill | ✅ 已注册（需求采集 / 输出规范 / 禁止事项 / 术语解释） |
| 型号库 | ❌ **不随包任何 SKU 型号库**；规格只来自可定位的原文声明与本次会话规格回执 |

## 安装（在 DSH 桌面版）

前置：仓库根已执行过 `pnpm install`，且插件已构建：

```bash
pnpm --filter dsh-plugin-zhuangji build
```

安装到 desktop profile（本地路径，等价于在该 profile 目录跑 `pnpm add`）：

```bash
dsh plugin --profile desktop add D:\dsh-zhuangji\packages\dsh-plugin
```

也可以先打成 tarball 再安装（不依赖仓库路径，适合分发给别人）：

```bash
pnpm --filter dsh-plugin-zhuangji build
cd packages/dsh-plugin && pnpm pack --pack-destination ../../dist
dsh plugin --profile desktop add ../../dist/dsh-plugin-zhuangji-1.6.0.tgz
```

> 打包清单由 `node tools/check-pack.mjs` 守卫（CI 会跑）：它检查 `lib/`、`cordis.patch.yml`、
> `dsh-plugin.json`、`data/**`、许可文件等是否**真的进了包**——`files` 里写了不存在的路径时
> npm 会**静默忽略**，测试不会报错，但用户装到的是残缺包。

安装后重启 DSH（或经插件管理器确认 `装机辅助 / dsh-plugin-zhuangji` 已启用）。

### 验收原则

- 改参数来源、抓取规则或依赖后必须重跑真实配置验收；历史通过结果不能沿用；
- 配置单应粘贴**型号原文**，不要复用 fixture 里的旧 `partId`；
- 缺字段必须显示为“数据缺失 / 无法判定”，不能写成通过；
- 报告不得出现未经工具返回的价格；
- 真实 DSH 验收以实际会话为准；没有通过的链路不会写成“已支持”。

### 排障

- **激活日志**：插件激活时打 `zhuangji activated: dsh-plugin-zhuangji@1.6.0（dataRoot=...）`，搜不到即未激活
- **报告尾行**：每份报告末尾有 `【体检版本】... · 【参数来源】已校验归属的原文声明 + 规格回执（不随包型号库）`；没有就是没调用新工具
- **peer 版本报错**：本包声明 peer `@deepseek-ai/cordis ~4.0.4`、`@deepseek-ai/dsh-tools 0.2.0-rc.2`；DSH RC 阶段 API 可能变，报错时按提示用 `allow-version` 豁免或对齐版本
- **参数抓取失败**：如实显示“未获取”，换官网页面或让卖家确认；不要用记忆参数补

## 包结构

```
├── package.json        # dsh.bundle.patch 清单 + peer/依赖 + icon
├── cordis.patch.yml    # bundle patch：insert 行注入 config.dataRoot（!!js dshHomePath）
├── locale/{en,zh}.json # 插件管理器展示文案
├── src/                # TS 源码（index / skill / catalog 加载 / audit / compare / build 工具）
├── scripts/build.mjs   # 构建：拷手工规则 + esbuild 打包（core 内联，@deepseek-ai/* external）
├── lib/index.js        # 构建产物（提交入库，保证目录随时可安装）
└── data/manual-rules/  # 手工知识规则（不随包 SKU 型号库）
```

## 开发

```bash
pnpm --filter dsh-plugin-zhuangji typecheck
pnpm --filter dsh-plugin-zhuangji lint
pnpm --filter dsh-plugin-zhuangji build
```
