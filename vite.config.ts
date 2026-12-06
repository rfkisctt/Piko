import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    proxy: {
      "/__github": {
        target: "https://github.com",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/__github/, ""),
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyReq) => {
            const repo = proxyReq.path.match(/^\/([^/]+\/[^/]+)\/graphs\/contributors-data/);
            proxyReq.setHeader("Accept", "application/json");
            proxyReq.setHeader("X-Requested-With", "XMLHttpRequest");
            if (repo) {
              proxyReq.setHeader(
                "Referer",
                `https://github.com/${repo[1]}/graphs/contributors`,
              );
            }
          });
        },
      },
    },
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "chrome105",
    minify: "esbuild",
    rollupOptions: {
      // Two windows, two pages: the notch and the settings window.
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        settings: fileURLToPath(new URL("./settings.html", import.meta.url)),
        ocr: fileURLToPath(new URL("./ocr.html", import.meta.url)),
        aura: fileURLToPath(new URL("./aura.html", import.meta.url)),
        preloader: fileURLToPath(new URL("./preloader.html", import.meta.url)),
      },
    },
  },
});
