import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  compileAgentStagePrompt,
  evaluateProofFlags,
  hasDownstreamCheckpoint,
  PIPELINE_TEMPLATES,
  pipelineAuthor,
  pipelineIdOf,
  pipelineRunTransitions,
  revisionTargetIndex,
  shouldPauseAtCheckpoint,
  summarizeDiff,
  truncateOutput,
  validatePipelineStages,
  type AgentStage,
  type ProofStage,
} from "./pipeline.ts"

describe("pipeline domain helpers", () => {
  it("matches the run status transition table in PipelineRun.tla", () => {
    const spec = readFileSync(join(import.meta.dirname, "../../specs/PipelineRun.tla"), "utf8")
    const modelled = [...(/^Transitions ==\n([\s\S]*?)\}\n/m.exec(spec)?.[1] ?? "").matchAll(/<<"(\w+)", "(\w+)">>/g)]
      .map(([, from, to]) => `${from} -> ${to}`)
      .toSorted()
    const coded = Object.entries(pipelineRunTransitions)
      .flatMap(([from, targets]) => targets.map((to) => `${from} -> ${to}`))
      .toSorted()
    expect(modelled.length).toBeGreaterThan(10)
    expect(coded).toEqual(modelled)
  })

  it("validates every built-in template", () => {
    for (const template of PIPELINE_TEMPLATES) {
      expect(validatePipelineStages(template.stages)).toBeNull()
    }
  })

  it("rejects empty stage lists, duplicate ids, and invalid gate timeouts", () => {
    expect(validatePipelineStages([])).toContain("at least one stage")
    expect(
      validatePipelineStages([
        {
          id: "dup",
          kind: "gate",
          name: "A",
          command: "echo ok",
          timeoutSeconds: 30,
          onFail: "fail",
        },
        {
          id: "dup",
          kind: "gate",
          name: "B",
          command: "echo ok",
          timeoutSeconds: 30,
          onFail: "fail",
        },
      ]),
    ).toContain("Duplicate stage id")
    expect(
      validatePipelineStages([
        {
          id: "g1",
          kind: "gate",
          name: "Fast",
          command: "echo ok",
          timeoutSeconds: 0,
          onFail: "fail",
        },
      ]),
    ).toContain("between 1 and 3600")
  })

  it("evaluates checkpoint pause policy deterministically", () => {
    expect(shouldPauseAtCheckpoint("always", false)).toBe(true)
    expect(shouldPauseAtCheckpoint("always", true)).toBe(true)
    expect(shouldPauseAtCheckpoint("if_flagged", false)).toBe(false)
    expect(shouldPauseAtCheckpoint("if_flagged", true)).toBe(true)
  })

  it("finds the nearest preceding agent stage for revision rewinds", () => {
    const stages = PIPELINE_TEMPLATES[0]!.stages
    expect(revisionTargetIndex(stages, 3)).toBe(0)
    expect(hasDownstreamCheckpoint(stages, 1)).toBe(true)
    expect(hasDownstreamCheckpoint(stages, 3)).toBe(false)
  })

  it("flags missing diff, failing gates, missing artifacts, and oversized blast radius", () => {
    const stage: ProofStage = {
      id: "proof",
      kind: "proof",
      name: "Proof",
      requirePassingGates: true,
      requireDiff: true,
      requireArtifact: true,
      maxChangedFiles: 1,
      captureCommand: null,
    }
    const empty = evaluateProofFlags(stage, {
      diff: summarizeDiff([]),
      gates: [
        {
          stageId: "g1",
          stageName: "Lint",
          command: "pnpm lint",
          passed: false,
          exitCode: 1,
          durationMs: 120,
          outputTail: "error",
        },
      ],
      artifacts: [],
    })
    expect(empty).toEqual([
      { code: "gates_failed", names: ["Lint"] },
      { code: "no_repo_changes" },
      { code: "missing_proof_artifact" },
    ])

    const oversized = evaluateProofFlags(stage, {
      diff: summarizeDiff([
        { path: "a.ts", status: "modified" },
        { path: "b.ts", status: "added" },
      ]),
      gates: [
        {
          stageId: "g1",
          stageName: "Lint",
          command: "pnpm lint",
          passed: true,
          exitCode: 0,
          durationMs: 90,
          outputTail: "",
        },
      ],
      artifacts: [{ id: "art-1", title: "Proof", kind: "document" }],
    })
    expect(oversized).toEqual([{ code: "too_many_changed_files", count: 2, limit: 1 }])

    const noGates = evaluateProofFlags(
      { ...stage, requireDiff: false, requireArtifact: false, maxChangedFiles: null },
      { diff: summarizeDiff([]), gates: [], artifacts: [] },
    )
    expect(noGates).toEqual([{ code: "no_passing_gate_after_changes" }])
  })

  it("compiles a narrow-scoped stage prompt with constraints and revision context", () => {
    const stage: AgentStage = {
      id: "fix",
      kind: "agent",
      name: "Fix parser",
      objective: "Handle empty headers cleanly.",
      doNot: "Do not touch unrelated routes.",
      verifyHint: "Run parser unit tests.",
      provider: null,
      model: null,
      effort: null,
    }
    const prompt = compileAgentStagePrompt({
      pipelineName: "Bugfix",
      stage,
      stageNumber: 1,
      totalStages: 4,
      runInput: "Issue #42",
      failedGateSummary: "AssertionError at line 12",
      revisionNote: "Keep backwards compatibility for v1 payloads.",
    })
    expect(prompt).toContain("Stage 1/4: Fix parser")
    expect(prompt).toContain("Issue #42")
    expect(prompt).toContain("Handle empty headers cleanly.")
    expect(prompt).toContain("Do not touch unrelated routes.")
    expect(prompt).toContain("AssertionError at line 12")
    expect(prompt).toContain("Keep backwards compatibility for v1 payloads.")
  })

  it("truncates long output from the head by UTF-8 bytes so multibyte text never exceeds the cap", () => {
    const output = "x".repeat(200) + "FINAL_ERROR"
    const truncated = truncateOutput(output, 40)
    expect(Buffer.byteLength(truncated, "utf8")).toBeLessThanOrEqual(40)
    expect(truncated.startsWith("... [truncated]\n")).toBe(true)
    expect(truncated.endsWith("FINAL_ERROR")).toBe(true)

    const multibyte = `${"漢".repeat(100)}終わり`
    const capped = truncateOutput(multibyte, 64)
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(64)
    expect(capped.startsWith("... [truncated]\n")).toBe(true)
    expect(capped.endsWith("終わり")).toBe(true)
  })

  it("round-trips pipeline thread authors", () => {
    expect(pipelineIdOf(pipelineAuthor("pipe-123"))).toBe("pipe-123")
    expect(pipelineIdOf("routine:r-1")).toBeNull()
  })
})
