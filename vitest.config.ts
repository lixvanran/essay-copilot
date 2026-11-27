import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // ★ scripts/ 下的测试**单独跑**（npm run test:tooling）——
    //   它们会启动子进程跑完整工具链（变异自检会再起一个 vitest），
    //   嵌在单元测试里会嵌套、拖慢、且可能与并行跑批冲突。
    include: ['lib/**/*.test.ts', 'app/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: ['lib/**/*.ts', 'app/api/**/*.ts'],
      exclude: ['**/*.test.ts', '**/*.d.ts']
    }
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.')
    }
  }
});