# 装机辅助（dsh-plugin-zhuangji）

一个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的电脑配置辅助插件。
它把一份配置单变成有依据的体检报告，帮助不懂硬件的人判断配置是否合理、能不能装、值不值得继续谈。

当前版本：v1.6.0

## 功能

| 功能 | 说明 |
|---|---|
| **F3 配置体检** | 检查装不上、点不亮等硬伤，指出兼容性风险和未获取的信息 |
| **F2 配置比较** | 对比两份配置，给出逐件差异、条件化建议和升级路径 |
| **F1 按预算生成** | 根据预算、用途和偏好联网查找候选，生成 1–3 档配置并逐件确认 |

插件不会编造价格、推荐购买渠道、做品牌排名或输出品控评分。缺少数据时会明确说明，不会用猜测补齐。

## 安装

### 环境要求

- DSH 桌面版。本版本在 DSH `0.2.0-rc.2` 上完成验证。
- 不需要单独安装 Node.js 或 pnpm，DSH 会使用内置 pnpm 完成插件安装。

### 从 GitHub Release 安装

1. 打开 [v1.6.0 Release](https://github.com/Jellyfish461/dsh-zhuangji/releases/tag/v1.6.0)，下载 `dsh-plugin-zhuangji-1.6.0.tgz`。
2. 在 DSH 中进入 **插件 → 添加插件 → 安装第三方插件**。
3. 粘贴下载文件的绝对路径，或直接粘贴安装包链接：

```text
https://github.com/Jellyfish461/dsh-zhuangji/releases/download/v1.6.0/dsh-plugin-zhuangji-1.6.0.tgz
```

4. 安装完成后选择 **立即启用**。如果插件卡片没有出现，重启一次 DSH。

如果终端中可以使用 `dsh` 命令，也可以执行：

```powershell
dsh plugin --profile desktop add "C:\Users\<你>\Downloads\dsh-plugin-zhuangji-1.6.0.tgz"
```

安装成功后，插件管理器会显示 **装机辅助**，激活日志中会出现：

```text
zhuangji activated: dsh-plugin-zhuangji@1.6.0
```

### 关于包名

`dsh-zhuangji` 是 GitHub 仓库名，不是 npm 包名。DSH 的插件管理器只有在 npm registry 能解析到同名包时，
才会根据一个短名称自动下载。

本插件的实际包名是 `dsh-plugin-zhuangji`，目前通过 GitHub Release 的 `.tgz` 安装包分发，尚未发布到 npm。
因此现在需要在“添加插件”中填写完整的 `.tgz` 链接或本地绝对路径；发布到 npm 后，才可以只输入
`dsh-plugin-zhuangji` 安装。

## 使用

新开一个会话，粘贴配置单后直接提问：

```text
帮我看看这份配置有什么问题
```

也可以用于配置比较：

```text
这两套哪个更适合 2K 游戏？主要差别在哪，后面还有哪些升级空间？
```

或者从预算开始：

```text
8000 元，含显示器，主要玩 3A，想要白色机箱，帮我出三套。
```

没有配置单时，插件会一次问清预算、用途、是否有旧件复用以及是否有硬性偏好。

### 报告内容

默认输出结论层：一句话结论、关键理由、风险，以及可以直接复制给卖家的问题。

| 继续追问 | 展开内容 |
|---|---|
| “明细呢 / 逐件对一下” | 数据层：逐件对照、违规明细、价格来源 |
| “凭什么这么说” | 依据层：规则 ID、证据等级、抓取原文和信息缺口 |

“数据缺失”和“来源等级不足”会分开标注：前者表示没有这项数据，后者表示数据不够权威。

## 数据原则

| 项 | 说明 |
|---|---|
| 型号库 | 安装包不包含 SKU 型号库；参数来自配置单原文和本次会话获取的官网证据 |
| 证据 | 规格回执会校验页面标题、正文、逐字引用和型号原文归属；不匹配则不签发 |
| 缺失值 | 缺字段显示为“数据缺失 / 无法判定”，不使用 `0`、空字符串或猜测填充 |
| 价格 | F3 不查价格；F1 只使用用户确认或 DSH 工具返回的当前价/区间 |
| 测试数据 | OpenDB 快照仅用于开发测试，遵循上游 CC BY-NC-SA 4.0，不进入安装包 |

兼容性、功率、尺寸等事实性判断由确定性规则计算，大模型只负责解析输入和解释结果。

## 已知边界

| 项 | 现状 |
|---|---|
| 参数核实 | 只认配置单原文或官网逐字证据；官网确实抓不到时才列 `CoverageGap` |
| F2 / F1 实机回归 | 代码已实现，真实 DSH 配对与搜索仍需按实际会话验收 |
| 价格 | 只做当前价/区间，不做历史价格曲线 |
| 售后政策 | 只采可核实的品牌政策原文 |
| 品牌品控评分、品牌排名、渠道推荐 | 明确不做 |
| DSH 兼容性 | 在 DSH `0.2.0-rc.2` 上完成验证；DSH 仍处于 RC 阶段，升级后如有 peer 报错需对齐版本 |

## 开发

```bash
pnpm install
pnpm -w typecheck
pnpm -w lint
pnpm -w test
pnpm --filter dsh-plugin-zhuangji build
node tools/check-pack.mjs
```

修改 `packages/core` 或数据后，必须重新构建 `packages/dsh-plugin/lib/index.js`。

## 许可

| 范围 | 许可 |
|---|---|
| 代码（`packages/`、`tools/` 等全部源码） | MIT，见 [LICENSE](LICENSE) |
| 开发测试用的上游型号数据 | CC BY-NC-SA 4.0 |
| 本项目手工整理的最小测试库 | MIT，规格引自公开产品页 |

安装包不包含型号数据。测试夹具的来源署名、修改说明与使用约束见
[`packages/core/data/NOTICE.md`](packages/core/data/NOTICE.md)。
