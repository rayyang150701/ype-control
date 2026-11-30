import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

// '@/…' 路徑別名（同 tsconfig），讓 src/lib/review 的測試可以直接載入伺服器端程式
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    // .claude/worktrees 是其他工作分支的副本，不要重複跑
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
});
