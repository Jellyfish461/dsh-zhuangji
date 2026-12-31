# 装机辅助（dsh-plugin-zhuangji）

一个给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）使用的电脑配置插件。

当前版本：**v3.0.1** · 支持 DSH：`0.3.0-rc.3` / `0.4.0-rc.2`。

## 功能

| 工具 | 功能 |
|---|---|
| `zhuangji_audit` | F3 配置体检：检查兼容性硬伤、风险、未核实项和信息缺口 |
| `zhuangji_compare` | F2 配置比较：输出逐件差异、条件建议和升级路径 |
| `zhuangji_build` | F1 按预算生成：校验模型检索到的候选并生成 1–3 条可调整路线 |

插件采用无状态工具 + 可编辑 skill：

- 价格、预算、兼容性、套装单计、排序和规则判断由确定性代码完成；
- 网页、商品、规格与价格由 DSH 宿主工具获取，插件不内置浏览器自动化或型号库；
- 缺失信息以 `null`、`CoverageGap` 或 `unverified` 返回，不猜测、不静默跳过；
- 不自动下单、支付、修改账户，不绕过登录、验证码或平台风控。

## 安装

### 从 GitHub Release 安装

下载 [v3.0.1 安装包](https://github.com/Jellyfish461/dsh-zhuangji/releases/download/v3.0.1/dsh-plugin-zhuangji-3.0.1.tgz)，
然后在 DSH 的 **插件 → 添加插件 → 安装第三方插件** 中填写安装包的绝对路径或下载链接：

```text
https://github.com/Jellyfish461/dsh-zhuangji/releases/download/v3.0.1/dsh-plugin-zhuangji-3.0.1.tgz
```

### 从 DSH 插件市场安装

1. 在 DSH 的 **插件 → 实验性插件** 中打开 **自定义插件索引**。
2. 打开 **发现**，点击 **添加索引源**，填入：

```text
https://github.com/Jellyfish461/dsh-zhuangji
```

3. 搜索“装机辅助”，确认来源后安装 `3.0.1`。

## 包清单

安装包包含：

- `lib/index.js`：已构建的插件入口；
- `dsh-plugin.json`、`cordis.patch.yml`、locale 和图标；
- 三个确定性工具与默认 `zhuangji` skill；
- 手工规则和平台知识表。

安装包不包含 SKU 型号库、会话授权、浏览器适配器或 CUA 桥接。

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

代码使用 MIT 许可，详见 [LICENSE](LICENSE)。随包数据和第三方署名见各 `NOTICE.md` 与 `data/LICENSE`。
