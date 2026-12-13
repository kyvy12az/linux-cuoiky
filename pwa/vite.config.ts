// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// Never set ssr.external or resolve.external: the Worker has no runtime module resolution, so
// the build fails. Never add compression (compressPublicAssets, vite-plugin-compression):
// hosting already compresses at the edge.
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  ...(process.env["NODE5_BUILD"] === "1" && {
    nitro: {
      preset: "node-server",
      output: { dir: "dist", serverDir: "dist/server", publicDir: "dist/client" },
    },
  }),
  vite: {
    server: {
      proxy: {
        "/api/v1/market/": "http://127.0.0.1:8000",
        "/api/v1/telegram/": "http://127.0.0.1:8000",
        "/ai/forecast": "http://127.0.0.1:8000",
        "/api/v1/ai/map-mpn": "http://127.0.0.1:8000",
      },
    },
    plugins: [
      VitePWA({
        strategies: "generateSW",
        filename: "sw.js",
        registerType: "autoUpdate",
        injectRegister: false,
        manifest: false,
        outDir: "dist/client",
        devOptions: { enabled: false },
        includeAssets: ["favicon.ico", "icons/*.png"],
        workbox: {
          navigateFallback: null as unknown as string,
          globPatterns: ["**/*.{js,css,html,ico,png,svg,webmanifest}"],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith("/api/v1/market/"),
              handler: "NetworkOnly",
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith("/api/v1/telegram/"),
              handler: "NetworkOnly",
            },
            {
              urlPattern: ({ request, url }) =>
                request.mode === "navigate" && !url.pathname.startsWith("/~oauth"),
              handler: "NetworkFirst",
              options: { networkTimeoutSeconds: 3 },
            },
          ],
        },
      }),
    ],
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
