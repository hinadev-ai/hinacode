import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type Project, type Thread } from "../../../shared/domain.ts"
import {
  PIPELINE_TEMPLATES,
  type Pipeline,
  type PipelineDecision,
  type PipelineRunDetail,
} from "../../../shared/pipeline.ts"
import { useThreads } from "../../stores/threads.ts"
import "../../index.css"
import { PipelinesPage } from "./PipelinesPage.tsx"

const at = "2026-12-29T12:00:00.000Z"

const folderProject: Project = {
  id: "proj-1",
  name: "hinacode",
  rootPath: "/repo/hinacode",
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  linearReview: false,
  folderIds: [],
  kind: "folder",
  actions: [],
}

let currentPipelines: ReadonlyArray<Pipeline> = []
let currentRuns: ReadonlyArray<PipelineRunDetail> = []
let currentAttentionRuns: ReadonlyArray<PipelineRunDetail> = []
let rpcCalls: Array<readonly [string, unknown]> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    rpcCalls.push([method, payload])
    if (method === "projects.list") return { result: [folderProject] }
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "settings.get") return { result: defaultSettings }
    if (method === "agents.binaries") return { result: [] }
    if (method === "pipelines.list") return { result: currentPipelines }
    if (method === "pipelines.runs") return { result: currentRuns }
    if (method === "pipelines.attention") return { result: currentAttentionRuns }
    if (method === "pipelines.create") {
      const input = payload as Omit<Pipeline, "id" | "createdAt" | "updatedAt" | "lastRun">
      const created: Pipeline = {
        ...input,
        id: "pipe-created",
        createdAt: at,
        updatedAt: at,
        lastRun: null,
      }
      currentPipelines = [...currentPipelines, created]
      return { result: created }
    }
    if (method === "pipelines.decide") {
      const { id, decision } = payload as { readonly id: string; readonly decision: PipelineDecision }
      const existing = currentAttentionRuns.find((run) => run.id === id) ?? currentRuns.find((run) => run.id === id)
      const nextStatus =
        decision.action === "revise" ? "running" : decision.action === "abort" ? "cancelled" : "completed"
      const updated: PipelineRunDetail = {
        ...existing!,
        status: nextStatus,
        finishedAt: nextStatus === "running" ? null : at,
      }
      currentRuns = currentRuns.map((run) => (run.id === id ? updated : run))
      currentAttentionRuns = currentAttentionRuns.filter((run) => run.id !== id)
      return { result: updated }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}

Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  rpcCalls = []
  currentPipelines = []
  currentRuns = []
  currentAttentionRuns = []
})

const renderPage = async () => {
  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/pipelines", component: PipelinesPage }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/thread/$threadId",
        component: () => <p>thread view</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/pipelines"] }),
  })
  await router.load()
  await render(
    <RegistryProvider>
      <Suspense>
        <RouterProvider router={router} />
      </Suspense>
    </RegistryProvider>,
  )
}

test("creates a pipeline from a starter template and edits stage controls by accessible label", async () => {
  await renderPage()

  await expect.element(page.getByText("No pipelines yet")).toBeVisible()
  await expect.element(page.getByText("Bugfix with Proof")).toBeVisible()

  const useButtons = page.getByRole("button", { name: "Use template" })
  await userEvent.click(useButtons.first())

  await expect.element(page.getByRole("dialog")).toBeVisible()
  await expect.element(page.getByLabelText("Project")).toHaveTextContent("hinacode")
  await expect.element(page.getByLabelText("Workspace")).toHaveTextContent("Isolated git worktree")
  await expect.element(page.getByLabelText("Default agent")).toHaveTextContent("Claude Code")
  const commandInput = page.getByLabelText("Shell command")
  await userEvent.clear(commandInput)
  await userEvent.fill(commandInput, "pnpm typecheck && pnpm test")
  await userEvent.click(page.getByRole("button", { name: "Create pipeline" }))

  await expect.poll(() => rpcCalls.some(([method]) => method === "pipelines.create")).toBe(true)
  const createCall = rpcCalls.find(([method]) => method === "pipelines.create")
  expect(createCall?.[1]).toMatchObject({
    projectId: "proj-1",
    name: "Bugfix with Proof",
    workspace: "worktree",
  })
  const createdStages = (
    createCall?.[1] as { readonly stages?: ReadonlyArray<{ readonly command?: string }> } | undefined
  )?.stages
  expect(createdStages?.[1]?.command).toBe("pnpm typecheck && pnpm test")
})

test("renders decision checkpoint from dedicated attention queue and sends stageRunId on revision", async () => {
  const template = PIPELINE_TEMPLATES[0]!
  currentPipelines = [
    {
      id: "pipe-1",
      projectId: "proj-1",
      name: "Bugfix with Proof",
      description: "Scoped fix with deterministic checks",
      workspace: "worktree",
      provider: "claude",
      model: "claude-sonnet-5-5",
      effort: null,
      stages: template.stages,
      createdAt: at,
      updatedAt: at,
      lastRun: null,
    },
  ]
  const awaitingRun: PipelineRunDetail = {
    id: "run-1",
    pipelineId: "pipe-1",
    pipelineName: "Bugfix with Proof",
    projectId: "proj-1",
    threadId: "thread-1",
    status: "awaiting_decision",
    input: "Fix header overflow on narrow pane",
    currentStageIndex: 3,
    stageCount: 4,
    revisionCount: 0,
    flagged: true,
    flagReasons: [{ code: "gate_exited", name: "Static & test gate", exitCode: 1 }],
    error: null,
    startedAt: at,
    updatedAt: at,
    finishedAt: null,
    proof: {
      capturedAt: at,
      diff: {
        fileCount: 2,
        added: 1,
        modified: 1,
        deleted: 0,
        files: [
          { path: "src/header.tsx", status: "modified" },
          { path: "src/header.test.tsx", status: "added" },
        ],
        truncated: false,
      },
      gates: [
        {
          stageId: "verify-gate",
          stageName: "Static & test gate",
          command: "pnpm test",
          passed: false,
          exitCode: 1,
          durationMs: 420,
          outputTail: "FAIL src/header.test.tsx: expected width <= 320",
        },
      ],
      artifacts: [{ id: "art-1", title: "Before and after screenshot", kind: "document" }],
      captureCommand: "git diff --stat",
      captureOutput: " src/header.tsx | 12 ++++----",
      flags: [{ code: "gates_failed", names: ["Static & test gate"] }],
    },
    stages: [
      {
        id: "sr-1",
        runId: "run-1",
        stageId: "decision",
        stageIndex: 3,
        stageKind: "checkpoint",
        stageName: "Human sign-off",
        attempt: 1,
        status: "awaiting_decision",
        summary: {
          code: "checkpoint_prompt",
          text: "Review the diff summary and deterministic gate output before accepting this fix.",
        },
        output: null,
        exitCode: null,
        durationMs: null,
        decisionNote: null,
        startedAt: at,
        finishedAt: null,
      },
    ],
  }
  currentAttentionRuns = [awaitingRun]
  currentRuns = []

  await renderPage()

  await expect.element(page.getByText("1 awaiting decision")).toBeVisible()
  await expect.element(page.getByText("FAIL src/header.test.tsx: expected width <= 320")).toBeVisible()
  await expect.element(page.getByText("1 artifact")).toBeVisible()
  await expect.element(page.getByText("Before and after screenshot")).toBeVisible()

  await userEvent.click(page.getByRole("button", { name: "Request revision" }))
  await userEvent.fill(page.getByLabelText("Request revision"), "Clamp container width to 320px")
  await userEvent.click(page.getByRole("button", { name: "Send revision" }))

  await expect.poll(() => rpcCalls.some(([method]) => method === "pipelines.decide")).toBe(true)
  const decideCall = rpcCalls.find(([method]) => method === "pipelines.decide")
  expect(decideCall?.[1]).toEqual({
    id: "run-1",
    stageRunId: "sr-1",
    decision: { action: "revise", note: "Clamp container width to 320px" },
  })
})

test("keeps decision checkpoints quiet for auto-approved runs and reveals proof on expand", async () => {
  currentRuns = [
    {
      id: "run-auto",
      pipelineId: "pipe-1",
      pipelineName: "Bugfix with Proof",
      projectId: "proj-1",
      threadId: "thread-auto",
      status: "completed",
      input: "Trim trailing whitespace in slug helper",
      currentStageIndex: 4,
      stageCount: 4,
      revisionCount: 0,
      flagged: false,
      flagReasons: [],
      error: null,
      startedAt: at,
      updatedAt: at,
      finishedAt: at,
      proof: {
        capturedAt: at,
        diff: {
          fileCount: 1,
          added: 0,
          modified: 1,
          deleted: 0,
          files: [{ path: "src/slug.ts", status: "modified" }],
          truncated: false,
        },
        gates: [
          {
            stageId: "verify-gate",
            stageName: "Static & test gate",
            command: "pnpm test",
            passed: true,
            exitCode: 0,
            durationMs: 180,
            outputTail: "All tests passed",
          },
        ],
        artifacts: [],
        captureCommand: null,
        captureOutput: null,
        flags: [],
      },
      stages: [
        {
          id: "sr-auto",
          runId: "run-auto",
          stageId: "decision",
          stageIndex: 3,
          stageKind: "checkpoint",
          stageName: "Human sign-off",
          attempt: 1,
          status: "auto_approved",
          summary: { code: "checkpoint_auto_approved" },
          output: null,
          exitCode: null,
          durationMs: 0,
          decisionNote: null,
          startedAt: at,
          finishedAt: at,
        },
      ],
    },
  ]

  await renderPage()

  await expect
    .element(page.getByText("No checkpoints waiting. Verified low-risk runs finish on their own."))
    .toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Toggle details for Bugfix with Proof" }))
  await expect.element(page.getByText("Auto-approved")).toBeVisible()
  await expect.element(page.getByText("1 file changed")).toBeVisible()
  await expect.element(page.getByText("1/1 gates passed")).toBeVisible()
})

test("renders failed gate output on a checkpoint even without a proof stage", async () => {
  currentAttentionRuns = [
    {
      id: "run-gate-only",
      pipelineId: "pipe-1",
      pipelineName: "Quick Check",
      projectId: "proj-1",
      threadId: "thread-gate-only",
      status: "awaiting_decision",
      input: "Run typecheck gate",
      currentStageIndex: 1,
      stageCount: 2,
      revisionCount: 1,
      flagged: true,
      flagReasons: [{ code: "gate_exited", name: "Typecheck", exitCode: 1 }],
      error: null,
      startedAt: at,
      updatedAt: at,
      finishedAt: null,
      proof: null,
      stages: [
        {
          id: "sr-gate-1",
          runId: "run-gate-only",
          stageId: "gate-1",
          stageIndex: 0,
          stageKind: "gate",
          stageName: "Typecheck",
          attempt: 1,
          status: "flagged",
          summary: { code: "gate_exited", exitCode: 1 },
          output: "src/app.ts(12,5): error TS2322: Type string is not assignable to number",
          exitCode: 1,
          durationMs: 310,
          decisionNote: null,
          startedAt: at,
          finishedAt: at,
        },
        {
          id: "sr-cp-1",
          runId: "run-gate-only",
          stageId: "cp-1",
          stageIndex: 1,
          stageKind: "checkpoint",
          stageName: "Sign off",
          attempt: 1,
          status: "awaiting_decision",
          summary: { code: "checkpoint_prompt", text: "Inspect failed typecheck" },
          output: null,
          exitCode: null,
          durationMs: null,
          decisionNote: null,
          startedAt: at,
          finishedAt: null,
        },
      ],
    },
  ]

  await renderPage()

  await expect.element(page.getByText("1 revision")).toBeVisible()
  await expect
    .element(page.getByText("src/app.ts(12,5): error TS2322: Type string is not assignable to number"))
    .toBeVisible()
})

test("renders failing gate output when the gate itself pauses in awaiting_decision", async () => {
  currentAttentionRuns = [
    {
      id: "run-direct-gate-cp",
      pipelineId: "pipe-1",
      pipelineName: "Default Blank Pipeline",
      projectId: "proj-1",
      threadId: "thread-direct-gate-cp",
      status: "awaiting_decision",
      input: "Verify blank shape",
      currentStageIndex: 1,
      stageCount: 2,
      revisionCount: 0,
      flagged: true,
      flagReasons: [{ code: "gate_exited", name: "Verification gate", exitCode: 1 }],
      error: null,
      startedAt: at,
      updatedAt: at,
      finishedAt: null,
      proof: null,
      stages: [
        {
          id: "sr-gate-direct",
          runId: "run-direct-gate-cp",
          stageId: "gate-1",
          stageIndex: 1,
          stageKind: "gate",
          stageName: "Verification gate",
          attempt: 1,
          status: "awaiting_decision",
          summary: { code: "gate_exited", exitCode: 1 },
          output: "FAIL src/parser.test.ts: expected 200 received 500",
          exitCode: 1,
          durationMs: 145,
          decisionNote: null,
          startedAt: at,
          finishedAt: at,
        },
      ],
    },
  ]

  await renderPage()

  await expect.element(page.getByText("FAIL src/parser.test.ts: expected 200 received 500")).toBeVisible()
})

test("a run whose agent waits for an answer says Needs you until the answer arrives", async () => {
  const run: PipelineRunDetail = {
    id: "run-asking",
    pipelineId: "pipe-asking",
    pipelineName: "Ship it",
    projectId: "proj-1",
    threadId: "thread-asking",
    status: "running",
    input: "",
    currentStageIndex: 0,
    stageCount: 1,
    revisionCount: 0,
    flagged: false,
    flagReasons: [],
    error: null,
    startedAt: at,
    updatedAt: at,
    finishedAt: null,
    proof: null,
    stages: [],
  }
  currentRuns = [run]
  currentPipelines = [
    {
      id: "pipe-asking",
      projectId: "proj-1",
      name: "Ship it",
      description: "",
      workspace: "worktree",
      provider: "claude",
      model: "claude-sonnet-5-5",
      effort: null,
      stages: PIPELINE_TEMPLATES[0]!.stages,
      createdAt: at,
      updatedAt: at,
      lastRun: run,
    },
  ]
  const setStatus = (status: Thread["status"]) =>
    useThreads.setState({ byId: { "thread-asking": { id: "thread-asking", status } as Thread } })
  setStatus("awaiting_approval")
  await renderPage()

  await expect.element(page.getByText("Needs you").first()).toBeVisible()
  expect(page.getByText("Needs you").elements()).toHaveLength(2)
  expect(page.getByText("Running", { exact: true }).elements()).toHaveLength(0)

  setStatus("running")
  await expect.element(page.getByText("Running", { exact: true }).first()).toBeVisible()
  expect(page.getByText("Needs you").elements()).toHaveLength(0)
})

test("hides stale attempt 1 gate failure output after attempt 2 passes", async () => {
  currentAttentionRuns = [
    {
      id: "run-second-attempt",
      pipelineId: "pipe-1",
      pipelineName: "Revised Pipeline",
      projectId: "proj-1",
      threadId: "thread-second-attempt",
      status: "awaiting_decision",
      input: "Verify retry",
      currentStageIndex: 1,
      stageCount: 2,
      revisionCount: 1,
      flagged: false,
      flagReasons: [],
      error: null,
      startedAt: at,
      updatedAt: at,
      finishedAt: null,
      proof: null,
      stages: [
        {
          id: "sr-gate-a1",
          runId: "run-second-attempt",
          stageId: "gate-1",
          stageIndex: 0,
          stageKind: "gate",
          stageName: "Typecheck",
          attempt: 1,
          status: "flagged",
          summary: { code: "gate_exited", exitCode: 1 },
          output: "STALE_ATTEMPT_1_ERROR",
          exitCode: 1,
          durationMs: 200,
          decisionNote: null,
          startedAt: at,
          finishedAt: at,
        },
        {
          id: "sr-gate-a2",
          runId: "run-second-attempt",
          stageId: "gate-1",
          stageIndex: 0,
          stageKind: "gate",
          stageName: "Typecheck",
          attempt: 2,
          status: "passed",
          summary: { code: "gate_passed", durationMs: 150 },
          output: "ok",
          exitCode: 0,
          durationMs: 150,
          decisionNote: null,
          startedAt: at,
          finishedAt: at,
        },
        {
          id: "sr-cp-a2",
          runId: "run-second-attempt",
          stageId: "cp-1",
          stageIndex: 1,
          stageKind: "checkpoint",
          stageName: "Final sign-off",
          attempt: 2,
          status: "awaiting_decision",
          summary: { code: "checkpoint_prompt", text: "Ready for approval" },
          output: null,
          exitCode: null,
          durationMs: null,
          decisionNote: null,
          startedAt: at,
          finishedAt: at,
        },
      ],
    },
  ]

  await renderPage()

  await expect.element(page.getByText("Ready for approval")).toBeVisible()
  await expect.element(page.getByText("STALE_ATTEMPT_1_ERROR")).not.toBeInTheDocument()
})
