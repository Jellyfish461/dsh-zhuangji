// ESLint 9 扁平配置（T-0.5）。
// 只做正确性检查，不管格式 —— 格式归 Prettier（.prettierrc）。
// 本项目由多个 agent 交替开发，此配置用于拦住风格漂移与低级错误。

import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "**/coverage/",
      "**/lib/", // 插件包的 esbuild 产物
      // docs / fixtures / data 不是代码（Prettier 同样忽略，见 .prettierignore）
      "docs/",
      "fixtures/",
      "data/",
      "tools/",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      // 未使用参数以下划线开头豁免（与既有代码的 _ctx / _build 约定一致）
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // 契约工程大量「纯类型导入」：强制 import type，与 verbatimModuleSyntax 配套
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
    },
  },
  {
    files: ["**/*.test-d.ts"],
    rules: {
      // 类型级断言文件：声明只为触发 @ts-expect-error，允许赋值后不再使用
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
);
