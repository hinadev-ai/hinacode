import { readFileSync } from "node:fs"

const html = readFileSync(new URL("out/renderer/index.html", import.meta.url), "utf8")
const startupScripts = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(
  ([, path]) => `out/renderer/${path}`,
)
const startupStyles = [...html.matchAll(/href="\.\/(assets\/[^"]+\.css)"/g)].map(([, path]) => `out/renderer/${path}`)

export default [
  { name: "Renderer startup JS", path: startupScripts, brotli: false, limit: "4.5 MB" },
  { name: "Renderer startup JS (gzip)", path: startupScripts, gzip: true, limit: "1.55 MB" },
  { name: "Renderer JS, all chunks", path: "out/renderer/assets/*.js", brotli: false, limit: "40 MB" },
  { name: "Renderer JS, all chunks (gzip)", path: "out/renderer/assets/*.js", gzip: true, limit: "11 MB" },
  { name: "Renderer startup CSS", path: startupStyles, brotli: false, limit: "330 kB" },
  { name: "Renderer startup CSS (gzip)", path: startupStyles, gzip: true, limit: "55 kB" },
  { name: "Renderer CSS, all", path: "out/renderer/assets/*.css", brotli: false, limit: "1.1 MB" },
  { name: "Main process JS", path: "out/main", brotli: false, limit: "14 MB" },
  { name: "Main process JS (gzip)", path: "out/main", gzip: true, limit: "3.3 MB" },
]
