# NOTICE — 数据许可与署名

**安装包不包含任何 SKU 型号库。** 运行期参数只来自配置单原文与本次会话抓取的官网观测，
详见仓库内 `docs/PROJECT.md` §7.1。

本目录（`packages/core/data/`）随包分发的只有本项目维护的手工知识规则
（`manual-rules/*.yaml`）与平台知识表（`platform-table.yaml`），它们不属于上游型号数据。

## 1. 上游型号数据在哪里

上游型号数据只存在于**开发测试夹具**，不进入安装包：

- `packages/core/test/fixtures/catalog-profile-test/`：从 OpenDB 全量快照抽取的测试画像；
- `fixtures/catalog/`：本项目手工整理的最小测试库（来源为公开规格页）。

其中 OpenDB 派生数据来源于
**[BuildCores OpenDB](https://github.com/buildcores/buildcores-open-db)**，
依据 **[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.txt)**
（全文见同目录 [`LICENSE`](LICENSE)）使用。上游快照信息（commit、构建时间）见测试画像目录的
`_meta.json`。

## 2. 署名（Attribution）

OpenDB 派生数据的原作者：**BuildCores OpenDB** 项目及其贡献者。

## 3. 许可链接（License link）

https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.txt

## 4. 我们修改了什么（What we changed）

对上游原始数据做了以下**确定性转换**（由 `tools/build-catalog.mjs` 生成全量开发快照，
再由 `tools/build-profile-catalog.mjs` 抽取测试画像，可重复构建）：

1. **代际筛选**：只保留 `releaseYear >= 2024` 的条目；
2. **字段映射**：按 `docs/PROJECT.md` 的数据模型把 OpenDB schema 映射为本项目
   `PartSpecs` 字段（含单位归一、枚举缩写如 `Micro ATX → MATX`、插槽名去空格等）；
3. **中国型号补充**：开发快照可合并 `tools/cn-supplement/` 中来源为品牌官网/ZOL 的少量条目；
4. **派生字段**：`variantKey` / `aliases` / `lifecycle` 为本项目生成。

这些转换只用于开发测试，不随插件分发。

## 5. 使用约束（NonCommercial / ShareAlike）

- **非商业**：上游数据不得用于商业用途；商业使用需向 BuildCores 取得单独授权。
- **相同方式共享**：若公开分发基于上游数据的修改版，须同样以 CC BY-NC-SA 4.0
  （或其兼容许可）发布。
- 本仓库的**代码**（`packages/*/src` 等）与**数据**许可分离：代码 MIT，
  上游型号数据 CC BY-NC-SA 4.0。
