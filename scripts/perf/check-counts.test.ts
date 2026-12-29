import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { countTraceEvents, evaluateChecks, formatCountsSummary } from "./check-counts.ts"

describe("check-counts helpers", () => {
  it("counts Paint and Layerize events from trace payload", () => {
    const counts = countTraceEvents({
      traceEvents: [
        { name: "Paint" },
        { name: "Layout" },
        { name: "Layerize" },
        { name: "Paint" },
        { name: "UpdateLayerTree" },
      ],
    })
    assert.deepEqual(counts, { paints: 2, layerizes: 1 })
  })

  it("evaluates ceilings and formats a Markdown summary", () => {
    const evaluated = evaluateChecks([
      { metric: "typing: renders / key", value: 1.5, limit: 4 },
      { metric: "typing: Paint events", value: 300, limit: 250 },
    ])
    assert.equal(evaluated[0]?.passed, true)
    assert.equal(evaluated[1]?.passed, false)
    const md = formatCountsSummary(evaluated, [{ metric: "typing: key-to-paint p50", value: "12 ms" }])
    assert.match(md, /PASS/)
    assert.match(md, /FAIL/)
    assert.match(md, /Informational timings/)
  })
})
