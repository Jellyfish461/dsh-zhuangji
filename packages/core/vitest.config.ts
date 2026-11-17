import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 只跑运行时测试；类型级断言（*.test-d.ts）由 `pnpm typecheck`（tsc --noEmit）负责
    include: ["test/**/*.test.ts"],
  },
});
