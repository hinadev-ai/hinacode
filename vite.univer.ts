import type { Plugin } from "vite"

const PATTERN_LOADERS = /const PATTERN_LOADERS = \{[\s\S]*?\n\};/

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
