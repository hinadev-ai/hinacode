import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { aggregateStalls, formatMarkdown, parseNdjson } from "./stalls-report.ts"

describe("stalls-report", () => {
  it("aggregates main stalls, rolling storms, and renderer LoAF entries", () => {
    const sample = [
      JSON.stringify({
        at: "2026-12-29T10:00:00.000Z",
        ms: 180,
        spans: [{ name: "sql", detail: "SELECT * FROM message WHERE thread_id = 'abc'", ms: 175 }],
      }),
      JSON.stringify({
        at: "2026-12-29T10:01:00.000Z",
        ms: 320,
        spans: [{ name: "sql", detail: "SELECT * FROM message WHERE thread_id = 'def'", ms: 310 }],
      }),
      JSON.stringify({
        kind: "storm",
        at: "2026-12-29T10:02:00.000Z",
        windowMs: 60000,
        tripped: [{ metric: "execGit", count: 145, threshold: 120 }],
      }),
      JSON.stringify({
        kind: "loaf",
        at: "2026-12-29T10:03:00.000Z",
        duration: 210,
        blockingDuration: 160,
        styleAndLayoutDuration: 45,
        scripts: [
          {
            invoker: "input",
            invokerType: "event-listener",
            sourceURL: "file:///app/out/renderer/assets/index.js",
            sourceFunctionName: "onKeyDown",
            duration: 180,
            forcedStyleAndLayoutDuration: 30,
          },
        ],
      }),
      JSON.stringify({
        kind: "loaf",
        at: "2026-12-29T10:04:00.000Z",
        duration: 150,
        blockingDuration: 100,
        styleAndLayoutDuration: 25,
        route: "/thread/t-1",
        lastInteraction: "keydown [role=combobox]",
        scripts: [],
      }),
      "not-valid-json",
    ].join("\n")

    const records = parseNdjson(sample)
    assert.equal(records.length, 5)

    const report = aggregateStalls(records, { files: ["stalls.ndjson", "renderer-stalls.ndjson"] })
    assert.equal(report.mainCount, 2)
    assert.equal(report.mainMaxMs, 320)
    assert.equal(report.mainStalls.length, 1)
    assert.equal(report.mainStalls[0]?.key, "sql: SELECT * FROM message WHERE thread_id = '?'")
    assert.equal(report.mainStalls[0]?.count, 2)
    assert.equal(report.mainStalls[0]?.sum, 500)
    assert.equal(report.storms.length, 1)
    assert.equal(report.storms[0]?.metric, "execGit")
    assert.equal(report.storms[0]?.maxRate, 145)
    assert.equal(report.rendererCount, 2)
    assert.equal(report.rendererMaxMs, 210)
    assert.equal(report.rendererLoafs[0]?.key, "index.js:onKeyDown")
    assert.equal(report.rendererLoafs[1]?.key, "/thread/t-1 (keydown [role=combobox])")

    const md = formatMarkdown(report)
    assert.match(md, /Main-process stalls/)
    assert.match(md, /Rolling 1-minute storms/)
    assert.match(md, /Renderer LoAF stalls/)
  })
})
