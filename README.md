# 装机辅助（dsh-plugin-zhuangji）

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）使用的电脑配置插件。

它不替你做“拍脑袋推荐”，而是把一台电脑的配置拆成可以核对的事实、可以复现的计算和明确列出的未知项，帮你少踩坑，把预算花在真正影响体验的地方。

当前版本：**v3.0.2** · 支持 DSH：`0.3.0-rc.3` / `0.4.0-rc.2`。

## 三个功能

### 配置体检

把配置单交给它，它会检查 CPU、主板、内存、显卡、机箱、电源和散热之间是否存在装不上、点不亮、性能受限或预算超支的问题，同时把尚未核实的参数、缺失的信息和需要向卖家确认的问题单独列出。

结论、数据明细和规则依据分层展示，方便逐项核对。对应工具：`zhuangji_audit`。

### 配置比较

把两套配置放在同一口径下逐件比较：差价具体花在哪个部件，哪些升级值得做，哪些只是重复投入，后续还有多少扩展空间。

信息不完整时不会硬判“平手”，而是明确告诉你当前能得出什么结论、还缺什么，以及在什么条件下选 A、什么条件下选 B。对应工具：`zhuangji_compare`。

### 按预算选配

告诉它用途、预算、已有硬件和偏好，它会结合 DSH 实时查到的候选与价格，生成 1–3 条可调整的装机路线。

每条路线都会说明选件理由、预算占用、兼容性结果和未核实项；你可以继续压预算、换外观、调性能，再让它重新收敛。对应工具：`zhuangji_build`。

## 为什么结果更可靠

- 价格、预算、兼容性、套装单计、排序和规则判断由确定性代码完成，不靠模型猜；
- 网页、商品、规格与价格由 DSH 宿主工具获取，插件不内置浏览器自动化或型号库；
- 缺失信息以 `null`、`CoverageGap` 或 `unverified` 返回，不猜测、不静默跳过；
- 插件采用无状态工具 + 可编辑 skill，三个功能可以单独调用，也可以按需要自由组合；
- 不自动下单、支付、修改账户，不绕过登录、验证码或平台风控。

## 安装

### 从 GitHub Release 安装

下载 [v3.0.2 安装包](https://github.com/Jellyfish461/dsh-zhuangji/releases/download/v3.0.2/dsh-plugin-zhuangji-3.0.2.tgz)，
然后在 DSH 的 **插件 → 添加插件 → 安装第三方插件** 中填写安装包的绝对路径或下载链接：

```text
https://github.com/Jellyfish461/dsh-zhuangji/releases/download/v3.0.2/dsh-plugin-zhuangji-3.0.2.tgz
```

### 从 DSH 插件市场安装

1. 在 DSH 的 **插件 → 实验性插件** 中打开 **自定义插件索引**。
2. 打开 **发现**，点击 **添加索引源**，填入：

```text
https://github.com/Jellyfish461/dsh-zhuangji
```

3. 搜索“装机辅助”，确认来源后安装 `3.0.2`。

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
