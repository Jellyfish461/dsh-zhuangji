# 装机辅助（dsh-plugin-zhuangji）

这是一个给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）用的电脑配置插件。
它把配置单整理成一份有依据的体检报告，帮不太懂硬件的人判断这套配置有没有明显问题、能不能装起来，
以及哪些地方还需要向卖家确认。

当前版本：v1.6.0

## 功能

| 功能 | 说明 |
|---|---|
| **F3 配置体检** | 检查装不上、点不亮等硬伤，指出兼容性风险和未获取的信息 |
| **F2 配置比较** | 对比两份配置，给出逐件差异、条件化建议和升级路径 |
| **F1 按预算生成** | 根据预算、用途和偏好联网查找候选，生成 1–3 档配置并逐件确认 |

插件不编造价格，不推荐购买渠道，也不做品牌排名或品控评分。遇到缺失的数据会直接说明，不会用猜测补齐。

## 安装

### 环境要求

- DSH 桌面版。本版本已在 DSH `0.2.0-rc.2` 上验证。
- 不需要另外安装 Node.js 或 pnpm；DSH 会用内置的 pnpm 安装插件。

### 从 GitHub Release 安装

1. 在 [v1.6.0 Release](https://github.com/Jellyfish461/dsh-zhuangji/releases/tag/v1.6.0) 下载 `dsh-plugin-zhuangji-1.6.0.tgz`。
2. 打开 DSH，进入 **插件 → 添加插件 → 安装第三方插件**。
3. 填入下载文件的绝对路径，或直接粘贴安装包链接：

```text
https://github.com/Jellyfish461/dsh-zhuangji/releases/download/v1.6.0/dsh-plugin-zhuangji-1.6.0.tgz
```

4. 安装完成后点 **立即启用**。如果没有看到插件卡片，重启一次 DSH。

终端里能用 `dsh` 命令的话，也可以执行：

```powershell
dsh plugin --profile desktop add "C:\Users\<你>\Downloads\dsh-plugin-zhuangji-1.6.0.tgz"
```

安装完成后，插件管理器里会出现 **装机辅助**，激活日志里会有：

```text
zhuangji activated: dsh-plugin-zhuangji@1.6.0
```

### 关于包名

`dsh-zhuangji` 是 GitHub 仓库名，不是 npm 包名。DSH 只有能在 npm registry 里找到同名包时，
才会凭一个短名称下载插件。

这个插件的包名是 `dsh-plugin-zhuangji`，现在通过 GitHub Release 的 `.tgz` 分发，还没有发布到 npm。
所以安装时要填完整的 `.tgz` 链接或本地绝对路径。等发布到 npm 后，才可以只输入
`dsh-plugin-zhuangji`。

## 使用

新开一个会话，粘贴配置单，然后直接问：

```text
帮我看看这份配置有什么问题
```

比较两套配置时，可以问：

```text
这两套哪个更适合 2K 游戏？主要差别在哪，后面还有哪些升级空间？
```

想从预算开始，可以这样：

```text
8000 元，含显示器，主要玩 3A，想要白色机箱，帮我出三套。
```

没有配置单时，插件会一次询问预算、用途、是否有旧件要复用，以及有没有硬性偏好。

### 报告内容

报告默认先给结论：一句话判断、关键理由、风险，以及可以直接复制给卖家的问题。

| 继续追问 | 展开内容 |
|---|---|
| “明细呢 / 逐件对一下” | 数据层：逐件对照、违规明细、价格来源 |
| “凭什么这么说” | 依据层：规则 ID、证据等级、抓取原文和信息缺口 |

“数据缺失”表示没有这项数据，“来源等级不足”表示数据不够权威，两者会分开说明。

## 数据原则

| 项 | 说明 |
|---|---|
| 型号库 | 安装包不包含 SKU 型号库；参数来自配置单原文和本次会话获取的官网证据 |
| 证据 | 规格回执会校验页面标题、正文、逐字引用和型号原文归属；不匹配则不签发 |
| 缺失值 | 缺字段显示为“数据缺失 / 无法判定”，不使用 `0`、空字符串或猜测填充 |
| 价格 | F3 不查价格；F1 只使用用户确认或 DSH 工具返回的当前价/区间 |
| 测试数据 | OpenDB 快照仅用于开发测试，遵循上游 CC BY-NC-SA 4.0，不进入安装包 |

兼容性、功率、尺寸这些事实由确定性规则计算；大模型只负责把输入整理成结构化数据，并解释结果。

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
