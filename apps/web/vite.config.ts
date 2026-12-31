// 日志服务未发送跨源响应头。本地只把公开瓦片路由到固定域名。
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
const resolve = createRequire(import.meta.url).resolve;
const proxy = {
  "/log/tile/": {
    target: "https://log.agentsonintents.com",
    changeOrigin: true,
    rewrite: (path: string) => path.slice(4),
  },
};
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy,
    fs: {
      deny: [
        ".env",
        ".env.*",
        "**/secrets/**",
        "**/broadcast/**",
        "*.{crt,pem,key}",
        "**/.git/**",
      ],
    },
  },
  preview: { proxy },
  resolve: { alias: { buffer: resolve("buffer/") } },
  // 钱包和 React 分包，按需载入硬件验证依赖。
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("/react-dom/") ||
            id.includes("/react/") ||
            id.includes("/scheduler/")
          )
            return "react";
          if (id.includes("/viem/") || id.includes("/ox/")) return "wallet";
        },
      },
    },
  },
});
