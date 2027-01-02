import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { build, type Plugin } from "vite"
import { lazyLocales, paraglide } from "../../vite.paraglide.ts"

const repo = resolve(import.meta.dirname, "../..")
const [outPath, ...resultsPaths] = process.argv.slice(2)
if (outPath === undefined || resultsPaths.length === 0)
  throw new Error("Usage: node scripts/message-ui-evals/build-report.ts <out.html> <results.json...>")

const RESULTS = "virtual:message-ui-results"
const WORKER = /new Worker\(new URL\("\.\/messageUi\.worker\.ts", import\.meta\.url\), \{ type: "module" \}\)/

const PLAIN_LINK = "({ children }) => children"
const STUBS: Readonly<Record<string, string>> = {
  "/components/HighlightedCode.tsx": "export const HighlightedCode = ({ code }) => code",
  "/components/MermaidDiagram.tsx": "export const MermaidDiagram = ({ code }) => code",
  "/components/Mention.tsx": "export const Mention = ({ token }) => token",
  "/components/WebLink.tsx": `export const isWebUrl = (href) => /^https?:/.test(href ?? ""); export const WebLink = ${PLAIN_LINK}; export const PullRequestReference = ${PLAIN_LINK}`,
  "/lib/resourceUrl.ts": `const files = import.meta.glob("../../../packages/message-ui/examples/media/*", { query: "?inline", import: "default", eager: true })
const named = Object.fromEntries(Object.entries(files).map(([path, url]) => [path.split("/").at(-1), url]))
const samples = { image: named["take-2.jpg"], video: named["take-2.webm"], audio: named["voice-warm.mp3"] }
export const resourceUrl = (url) => {
  const [, kind, source = ""] = /^hinacode-media:\\/\\/thread\\/[^/]+\\/([^/]+)\\/(.*)$/.exec(url) ?? []
  return named[decodeURIComponent(source).split("/").at(-1)] ?? samples[kind] ?? url
}
export const resourceSrcSet = (srcSet) => srcSet
export const servedSandbox = () => "allow-scripts"`,
  "/components/transcriptFiles.ts": "export const useTranscriptFiles = () => null",
  "/paraglide/messages/ja.js": "export {}",
  "/paraglide/messages/zh-CN.js": "export {}",
  "/paraglide/messages/zh-TW.js": "export {}",
}

const standalone = (): Plugin => ({
  name: "message-ui-report",
  enforce: "pre",
  resolveId: (id) => (id === RESULTS ? `\0${RESULTS}` : null),
  load(id) {
    if (id === `\0${RESULTS}`)
      return `export default [${resultsPaths.map((path) => readFileSync(path, "utf8")).join(",")}]`
    const stub = Object.entries(STUBS).find(([path]) => id.endsWith(path))
    return stub === undefined ? null : stub[1]
  },
  transform(code, id) {
    if (id.endsWith("/lib/messageUi.ts")) {
      if (!WORKER.test(code)) throw new Error("messageUi.ts no longer starts its worker the way this report expects.")
      return `import MessageUiWorker from "./messageUi.worker.ts?worker&inline"\n${code.replace(WORKER, "new MessageUiWorker()")}`
    }
    if (!id.includes("/src/renderer/") || !code.includes("window.hinacode")) return null
    return code.replaceAll("window.hinacode", "window.hinacodeStub")
  },
})

const output = await build({
  root: import.meta.dirname,
  configFile: false,
  logLevel: "warn",
  resolve: { alias: { "@": resolve(repo, "src/renderer") } },
  plugins: [standalone(), react(), tailwindcss(), paraglide(), lazyLocales()],
  worker: { format: "iife", rollupOptions: { output: { inlineDynamicImports: true } } },
  build: {
    write: false,
    target: "es2024",
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    rollupOptions: { input: resolve(import.meta.dirname, "report.html"), output: { inlineDynamicImports: true } },
  },
})
const files = (Array.isArray(output) ? output : [output]).flatMap((result) => ("output" in result ? result.output : []))
const script = files.flatMap((file) => (file.type === "chunk" ? [file.code] : [])).join("\n")
const styles = files
  .flatMap((file) => (file.type === "asset" && file.fileName.endsWith(".css") ? [String(file.source)] : []))
  .join("\n")
  .replaceAll(/@font-face\s*\{[^}]*\}/g, (face) =>
    /font-family:\s*["']?(?:DM Sans|Geist Tabular)/.test(face) ? face : "",
  )
const captions = readFileSync(resolve(repo, "packages/message-ui/examples/media/take-1.vtt"), "utf8")
const stub = `window.hinacodeStub = { rpc: (method) => method === "threads.steer" ? Promise.resolve({ result: undefined }) : method === "media.check" ? Promise.resolve({ result: { status: "ready", readable: true } }) : method === "media.read" ? Promise.resolve({ result: { dataUrl: "data:text/vtt," + encodeURIComponent(${JSON.stringify(captions)}) } }) : new Promise(() => undefined), onEvent: () => () => undefined, pathForFile: () => "", liquidGlass: false, runtime: { kind: "web" } }`
const html = readFileSync(resolve(import.meta.dirname, "report.html"), "utf8")
  .replace("</head>", () => `<style>${styles}</style></head>`)
  .replace(
    '<script type="module" src="./report.tsx"></script>',
    () => `<script>${stub}</script><script type="module">${script.replaceAll("</script", "<\\/script")}</script>`,
  )
writeFileSync(outPath, html)
const mb = (text: string) => `${(text.length / 1e6).toFixed(1)} MB`
console.log(`${outPath}: ${mb(html)}, of which scripts ${mb(script)} and styles ${mb(styles)}`)
