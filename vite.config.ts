import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// ラボ版（VITE_LAB=1。typeheroes.net/lab/ に置く試作）は検索に載せない
const labNoIndex = (): Plugin => ({
  name: "lab-noindex",
  transformIndexHtml(html) {
    if (process.env.VITE_LAB !== "1") return html;
    return html
      .replace("<head>", '<head>\n    <meta name="robots" content="noindex, nofollow" />')
      .replace("<title>", "<title>[LAB] ");
  },
});

// GitHub Pages 配信を想定して相対パスでビルドする（/ でも /lab/ でも同じ成果物が動く）
export default defineConfig({
  base: "./",
  plugins: [react(), labNoIndex()],
});
