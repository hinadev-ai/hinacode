import { availableParallelism } from "node:os"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import { playwright } from "@vitest/browser-playwright"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"
import { withoutExcalidrawMermaid } from "./vite.excalidraw.ts"
import { lazyLocales, paraglide } from "./vite.paraglide.ts"
import { withoutUniverHyphenation, withoutUniverScrollbarReset } from "./vite.univer.ts"

const MAX_WORKERS = 4

export default defineConfig({
  test: {
    maxWorkers: Math.max(1, Math.min(MAX_WORKERS, availableParallelism() - 1)),
    globalSetup: "./vitest.global-setup.ts",
    projects: [
      {
        resolve: { alias: { "@": fileURLToPath(new URL("./src/renderer", import.meta.url)) } },
        test: {
          name: "unit",
          include: [
            "src/**/*.test.ts",
            "packages/*/src/**/*.test.ts",
            "apps/web/src/**/*.test.ts",
            "scripts/message-ui-evals/*.test.ts",
          ],
          exclude: ["src/**/*.integration.test.ts"],
        },
      },
      {
        // FIXME: a string skips Vite's Expo tsconfig lookup, and CI installs only the root workspace
        esbuild: { tsconfigRaw: "{}" },
        resolve: {
          alias: {
            "@shared": fileURLToPath(new URL("./src/shared", import.meta.url)),
            "@": fileURLToPath(new URL("./apps/mobile/src", import.meta.url)),
          },
          // FIXME: two copies of effect cannot decode each other's schemas
          dedupe: ["effect"],
        },
        test: {
          name: "mobile",
          include: ["apps/mobile/src/{lib,stores}/*.test.ts"],
        },
      },
      {
        resolve: { alias: { "@": fileURLToPath(new URL("./src/renderer", import.meta.url)) } },
        plugins: [
          react(),
          tailwindcss(),
          paraglide(),
          lazyLocales(),
          withoutExcalidrawMermaid(),
          withoutUniverHyphenation(),
          withoutUniverScrollbarReset(),
        ],
        // FIXME: Vite finds lazily imported dependencies only when a test loads them, then re-optimizes and reloads mid-run
        optimizeDeps: {
          include: [
            "pele/lazy",
            "react-dom/server",
            "shiki/core",
            "shiki/engine/javascript",
            "@excalidraw/excalidraw",
            "@observablehq/plot",
            "@hinacode/message-ui > acorn",
            "@hinacode/message-ui > acorn-jsx",
            "@hinacode/message-ui > quickjs-emscripten-core",
            "@hinacode/message-ui > @jitl/quickjs-singlefile-mjs-release-sync",
            "@univerjs/presets",
            "@univerjs/preset-sheets-core",
          ],
        },
        test: {
          name: "component",
          include: ["src/renderer/**/*.component.test.tsx"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
          },
        },
      },
      {
        test: {
          name: "integration",
          include: ["src/**/*.integration.test.ts"],
          testTimeout: 30_000,
          hookTimeout: 30_000,
          expect: { poll: { timeout: 10_000 } },
          setupFiles: "./vitest.integration-setup.ts",
        },
      },
    ],
  },
})
