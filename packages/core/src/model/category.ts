/** 品类定义（10 号契约 §2.1） */

/** 八大件 —— 核心品类，配置单必须齐全 */
export type CoreCategory =
  "cpu" | "motherboard" | "gpu" | "memory" | "storage" | "psu" | "cooler" | "case";

/** 外围品类 —— 整机商配置单里常见，但不属于八大件 */
export type ExtraCategory = "monitor" | "keyboard_mouse" | "fan" | "os" | "other";

export type Category = CoreCategory | ExtraCategory;
