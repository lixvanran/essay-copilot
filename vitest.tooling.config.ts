import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * 工具链测试的独立配置（v0.7.2）
 *
 * 为什么单独一份：
 *   scripts/ 下的测试会**启动子进程跑完整工具链**（变异自检会再起一个 vitest），
 *   嵌在主单元测试里会嵌套、拖慢，且可能与并行跑批冲突。
 *
 * 用法：npm run test:tooling
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['scripts/**/*.test.ts'],
    // 工具链测试本身耗时较长（变异自检要跑 10 个变异）
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.')
    }
  }
});
