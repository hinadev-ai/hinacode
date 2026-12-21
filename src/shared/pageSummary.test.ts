import { describe, expect, test } from "vitest"
import { pageSummary } from "./pageSummary.ts"

describe("pageSummary", () => {
  test("prefers meta description including apostrophes and ignores commented meta tags", () => {
    const html = `<!doctype html><html><head><!-- <meta name="description" content="Ignored comment meta"> --><meta name="description" content="API's p95 latency across regions."></head><body><p>Fallback paragraph.</p></body></html>`
    expect(pageSummary(html)).toBe("API's p95 latency across regions.")
  })

  test("extracts the first meaningful paragraph while ignoring scripts and styles", () => {
    const html = `<!doctype html><html><head><style>p { color: red; }</style></head><body><script>const p = "<p>ignored script text</p>"</script><h1>Title</h1><p>Short</p><p>Measured <strong>throughput</strong> &amp; p95 latency across 4 regions.</p></body></html>`
    expect(pageSummary(html)).toBe("Measured throughput & p95 latency across 4 regions.")
  })

  test("decodes entities in a single pass without throwing on out-of-range code points", () => {
    const html = `<p>Keep &amp;lt;literal&amp;gt; and safe &#9999999; &#xdeadbeef; &#65; entities.</p>`
    expect(pageSummary(html)).toBe("Keep &lt;literal&gt; and safe &#9999999; &#xdeadbeef; A entities.")
  })

  test("returns null when no summary text exists", () => {
    expect(pageSummary("<!doctype html><html><body><canvas></canvas></body></html>")).toBeNull()
  })
})
