/**
 * 变体键 VariantKey（10 号契约 §2.2）。
 *
 * 唯一标识一个可购买的 SKU。
 * 格式：`{category}:{brandKey}:{modelKey}:{discriminator}`
 * 例："gpu:galax:5070ti-moren-oc:16g"
 *     "memory:teamgroup:xtreem-zenith:ddr5-8200-48g-kit2"
 *     "psu:seasonic:focus-gx:850w"
 *
 * 🚨 最重要的语义规则：
 * 两个 VariantKey 不同的型号，永远不可以被当作同一个东西比较、聚合或替换。
 *  - 「RTX 5070 Ti 16G 魔刃 OC」与「RTX 5070 Ti 16G 金属大师」→ 不同的 VariantKey，价格不可合并
 *  - 「致态 TiPro9000 2TB」与「致态 TiPro9000 1TB」→ 不同
 *  - 「海韵 FOCUS GX-850」与「海韵 FOCUS GX-750」→ 不同
 *
 * discriminator 的确定规则（按品类）：
 * | 品类        | discriminator 组成                    | 例                     |
 * |-------------|---------------------------------------|------------------------|
 * | cpu         | 无（型号本身唯一）                     | ""                     |
 * | gpu         | 显存容量 + 版本/系列                  | "16g", "8g"            |
 * | memory      | 代际 + 频率 + 总容量 + 套装条数        | "ddr5-8200-48g-kit2"   |
 * | storage     | 容量                                   | "2tb"                  |
 * | psu         | 额定功率                               | "850w"                 |
 * | motherboard | 无（型号唯一）                         | ""                     |
 * | cooler      | 无                                     | ""                     |
 * | case        | 无                                     | ""                     |
 */
export type VariantKey = string;
