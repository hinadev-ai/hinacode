import type { Plugin } from "vite"

const PATTERN_LOADERS = /const PATTERN_LOADERS = \{[\s\S]*?\n\};/
const SCROLLBAR_RESET = /\*\s*\{\s*scrollbar-color:\s*initial;\s*scrollbar-width:\s*initial;?\s*\}/

export const withoutUniverHyphenation = (): Plugin => ({
  name: "hinacode-without-univer-hyphenation",
  enforce: "pre",
  transform: (code, id) => {
    if (!id.includes("@univerjs/engine-render") || !code.includes("PATTERN_LOADERS")) return null
    if (!PATTERN_LOADERS.test(code)) {
      throw new Error("Univer changed how it loads hyphenation patterns. Update vite.univer.ts.")
    }
    return { code: code.replace(PATTERN_LOADERS, "const PATTERN_LOADERS = {};"), map: null }
  },
})

// FIXME: Univer's stylesheet resets scrollbar-width on every element outside a cascade layer, so opening a sheet brings back each scrollbar the app hides
export const withoutUniverScrollbarReset = (): Plugin => ({
  name: "hinacode-without-univer-scrollbar-reset",
  enforce: "pre",
  transform: (code, id) => {
    if (!/@univerjs\/preset-sheets-core\/lib\/index\.css/.test(id)) return null
    if (!SCROLLBAR_RESET.test(code)) {
      throw new Error("Univer changed its scrollbar reset. Update vite.univer.ts.")
    }
    return { code: code.replace(SCROLLBAR_RESET, ""), map: null }
  },
})
