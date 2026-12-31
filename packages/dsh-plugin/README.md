# dsh-plugin-zhuangji —— 装机辅助 DSH 插件

给不懂硬件的人用的电脑配置插件。它把一套配置看明白、把两套方案比清楚、再从预算反推一台能落地的电脑；每一步都尽量给出依据，并把不知道的部分明确说出来。

## 三个功能

### 配置体检

粘贴一份配置单，检查 CPU、主板、内存、显卡、机箱、电源和散热之间有没有兼容性硬伤，功耗与尺寸是否匹配，预算是否超支，并把尚未核实的参数和信息缺口列清楚。

结果分为结论、数据和依据三层，既能先看“能不能装、有没有坑”，也能继续追问“为什么”。对应工具：`zhuangji_audit`。

### 配置比较

把两套配置放到同一口径下逐件对比，说明差价花在哪个部件、哪些升级值得、哪些只是重复投入，以及后续还有多少升级空间。

信息不足时不会把未知项算成“平手”，而是保留条件化结论：什么情况下选 A，什么情况下选 B，还需要补哪些数据。对应工具：`zhuangji_compare`。

### 按预算选配

根据用途、预算、已有硬件和偏好，结合 DSH 实时查到的候选与价格，生成 1–3 条可调整的装机路线。

每条路线都带有选件理由、预算占用、兼容性检查和未核实项；用户反馈后可以继续换件、压预算或调整方向。对应工具：`zhuangji_build`。

## 工作方式

- 三个工具都是无状态的确定性代码，不绑定会话、没有固定调用顺序；
- 价格、预算、兼容性、套装单计、选件排序和规则判定全部由 `core` 完成；
- 网页、商品、规格与价格获取交给 DSH 宿主的 computer use、`web_search` / `web_fetch` 和用户询问；
- 插件注册一份可复制、修改或替换的默认 `zhuangji` skill，只说明流程与解释方式；
- 缺失信息以 `null`、`CoverageGap` 或 `unverified` 返回，不猜测、不静默跳过；
- 插件不自建登录会话、Cookie、浏览器配置、CUA 桥、平台适配器或采购状态机，不自动下单、支付、开会员或修改账户。

## 当前形态（v3.0.2）

| 组件 | 说明 |
|---|---|
| `zhuangji_audit` | 配置体检：校验轻量 Build，返回 H/S/P 规则、预算、缺口与来源未核实项 |
| `zhuangji_compare` | 配置比较：A/B 观察隔离，逐件差异、条件推荐与升级路径 |
| `zhuangji_build` | 按预算选配：接收需求与候选观察，确定性剪枝、排序并返回 1–3 条路线 |
| `zhuangji` skill | 默认流程说明，可直接修改或新增自己的 skill |
| 型号库 | 不随包任何 SKU 型号库；规格和价格只来自调用方传入的观察或用户输入 |

三个工具可以单独使用，也可以按需要自由组合；缺失信息都会明确标注。

## 安装（DSH 桌面版）

支持宿主：DSH `0.3.0-rc.3`（Cordis `4.2.1`）与 DSH `0.4.0-rc.2`（Cordis `4.3.0`）。

```bash
pnpm install
pnpm --filter dsh-plugin-zhuangji build
dsh plugin --profile desktop add D:\dsh-zhuangji\packages\dsh-plugin
```

也可以先打包再安装：

```bash
pnpm --filter dsh-plugin-zhuangji build
cd packages/dsh-plugin
pnpm pack --pack-destination ../../dist
dsh plugin --profile desktop add ../../dist/dsh-plugin-zhuangji-3.0.2.tgz
```

安装后重启 DSH，确认插件管理器显示「装机辅助」且工具列表只有上述三个工具。

打包清单由 `node tools/check-pack.mjs` 守卫，检查 `lib/index.js`、清单、locale、数据文件和
v3.0 禁止项（不重新带入会话、回执、CUA 桥或随包型号库）。

## 观察与输入

`ObservedOffer` 字段：

`platform`、`store`、`url`、`model`、`sku`、`priceCents`、`stock`、`specs`、`sourceQuote`、
`observedAt`。

- 金额统一为整数分（`Cents`），缺失必须是 `null`；
- `sourceQuote` 应为页面逐字片段，`observedAt` 使用 ISO 8601；
- URL、观察时间或逐字引用缺失时仍可传入，但会在 `unverified` 中明确标注；
- `zhuangji_build` 从候选观察中确定性选择未被排除的最低价，同一 `bundleId` 只计一次；
- 插件把输入视为调用方提供的数据，不宣称已独立验证来源，也不会编造价格或参数。

## 包结构

```
├── package.json        # 插件清单、依赖与构建脚本
├── cordis.patch.yml    # 最小 bundle patch
├── dsh-plugin.json     # DSH 插件清单
├── locale/{en,zh}.json # 插件管理器展示文案
├── src/                # 薄壳：index / skill / tools
├── scripts/build.mjs   # 拷贝规则数据并 esbuild 打包 core
├── lib/index.js        # 构建产物（提交入库）
└── data/               # 手工规则与平台知识表（不随包 SKU 型号库）
```

## 开发

```bash
pnpm -w typecheck
pnpm -w lint
pnpm -w test
pnpm --filter dsh-plugin-zhuangji build
node tools/check-pack.mjs
```
