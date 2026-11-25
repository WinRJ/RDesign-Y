import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { inspectAttr } from 'kimi-plugin-inspect-react'

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [inspectAttr(), react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // docx 只在 `@rdesign/core/lld-docx` 子路径里用，Web 端从不 import 它（Word 版走 CLI 生成）。
  // 但只要开发时有人（或某次全量模块巡检）请求到 renderers/lld-docx.ts，Vite 就会把它当成
  // 「运行期新发现的依赖」去重新预构建，中途删 deps_temp 时若被杀掉，整个 dev server 直接退出——
  // 页面表现为打不开。排除它：真被请求时按源文件直供，不触发重新优化。
  //
  // entries 必须是全量源码：默认只从 index.html 爬静态 import，爬不到的包（radix-* / recharts /
  // vaul / sonner 等只在侧栏组件里出现）会在打开对应页签的那一刻才被发现，于是运行中触发重新预构建。
  // 首次就扫全，之后不再有「运行期新发现」这一步。
  optimizeDeps: {
    entries: ["index.html", "src/**/*.{ts,tsx}"],
    exclude: ["docx"],
  },
});
