import type { Pipeline, PipelineRunDetail } from "../../src/shared/pipeline.ts"
import { pullRequestOverrides, pullRequests } from "./fixtures.ts"
import type { Overrides, Scenario } from "./scenarios.ts"

const AT = "2026-12-29T09:00:00.000Z"

const PATCH = `diff --git a/src/shared/handshake.ts b/src/shared/handshake.ts
index 3b18e51..a9d2f04 100644
--- a/src/shared/handshake.ts
+++ b/src/shared/handshake.ts
@@ -1,9 +1,14 @@
-export const PROTOCOL_VERSION = 1
+import { x25519 } from "@noble/curves/ed25519"
+import { chacha20poly1305 } from "@noble/ciphers/chacha"
+
+export const PROTOCOL_VERSION = 2
 
 // The client proves it holds the pairing token before the first frame.
 export const verifyProof = (proof: string, nonce: string) => {
-  const expected = hmac(nonce)
+  const expected = hmac(nonce, publicKey)
   if (proof.length !== expected.length) return false
   return timingSafeEqual(proof, expected)
 }
+
+export const keyPair = () => x25519.keygen()
diff --git a/docs/relay.md b/docs/relay.md
new file mode 100644
index 0000000..c1a2b3d
--- /dev/null
+++ b/docs/relay.md
@@ -0,0 +1,3 @@
+# Relay
+
+Frames are sealed end to end.
`

const terminal = {
  id: "terminal-1",
  threadId: "$MAIN",
  cwd: "/work/hinacode",
  cols: 120,
  rows: 16,
  status: "running",
  exitCode: null,
  title: "zsh",
  command: null,
  lastExitCode: null,
} as const

const terminalOutput = [
  "\x1b[36m~/work/hinacode\x1b[0m \x1b[90mfeat/relay-e2e\x1b[0m $ pnpm test src/shared/handshake.test.ts",
  " \x1b[32m✓\x1b[0m src/shared/handshake.test.ts \x1b[2m(6 tests)\x1b[0m \x1b[33m41ms\x1b[0m",
  " \x1b[31m✗\x1b[0m src/main/remote/socket.test.ts \x1b[2m(1 failed)\x1b[0m",
  "   \x1b[31mexpected close code 4000, got 1006\x1b[0m",
  "\x1b[34m Test Files \x1b[0m 1 failed, 1 passed (2)",
  "\x1b[35m Duration \x1b[0m 1.2s",
  "\x1b[36m~/work/hinacode\x1b[0m \x1b[90mfeat/relay-e2e\x1b[0m $ ",
].join("\r\n")

const stages: Pipeline["stages"] = [
  {
    id: "s1",
    kind: "agent",
    name: "Fix",
    objective: "Reproduce the bug, then fix it.",
    doNot: "",
    verifyHint: "",
    provider: null,
    model: null,
    effort: null,
  },
  { id: "s2", kind: "gate", name: "Tests", command: "pnpm test", timeoutSeconds: 600, onFail: "checkpoint" },
  { id: "s3", kind: "checkpoint", name: "Review", prompt: "Is the fix ready to merge?", policy: "always" },
]

const run = (id: string, status: PipelineRunDetail["status"], fields: Partial<PipelineRunDetail>) =>
  ({
    id,
    pipelineId: "pipeline-1",
    projectId: "$PROJECT",
    threadId: "$MAIN",
    status,
    input: "Relay drops the first frame after a reconnect",
    currentStageIndex: 2,
    revisionCount: 0,
    flagged: false,
    flagReasons: [],
    error: null,
    startedAt: AT,
    updatedAt: AT,
    finishedAt: status === "completed" || status === "failed" ? "2026-12-29T09:14:00.000Z" : null,
    pipelineName: "Fix a bug with proof",
    stageCount: stages.length,
    proof: null,
    stages: stages.map((stage, index) => ({
      id: `${id}-${stage.id}`,
      runId: id,
      stageId: stage.id,
      stageIndex: index,
      stageKind: stage.kind,
      stageName: stage.name,
      attempt: 1,
      status: index < 2 ? "passed" : status === "awaiting_decision" ? "awaiting_decision" : "approved",
      summary:
        stage.kind === "checkpoint"
          ? { code: "checkpoint_prompt", text: stage.prompt }
          : stage.kind === "gate"
            ? { code: "gate_passed", durationMs: 41_000 }
            : null,
      output: null,
      exitCode: null,
      durationMs: 41_000,
      decisionNote: null,
      startedAt: AT,
      finishedAt: index < 2 ? AT : null,
    })),
    ...fields,
  }) satisfies PipelineRunDetail

const waitingRun = run("run-1", "awaiting_decision", {})

const pipelines: Overrides = {
  "pipelines.list": {
    result: [
      {
        id: "pipeline-1",
        projectId: "$PROJECT",
        name: "Fix a bug with proof",
        description: "Reproduce, fix, run the tests, then ask before merging.",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: "high",
        stages,
        createdAt: AT,
        updatedAt: AT,
        lastRun: null,
      },
    ],
  },
  "pipelines.attention": { result: [waitingRun] },
  "pipelines.runs": {
    result: [
      run("run-2", "running", { input: "Pin the relay certificate per machine" }),
      run("run-3", "completed", { input: "Show relay latency in the machines popover" }),
      run("run-4", "failed", { input: "Retry the handshake", error: { code: "worktree_setup_failed" } }),
    ],
  },
}

const changes: Overrides = {
  "threads.changes": {
    result: {
      files: [
        { path: "src/shared/handshake.ts", status: "modified" },
        { path: "docs/relay.md", status: "added" },
      ],
      patch: PATCH,
    },
  },
}

const terminals: Overrides = {
  "terminal.list": { result: [terminal] },
  "terminal.attach": { result: { session: terminal, offset: terminalOutput.length, data: terminalOutput } },
}

export const mainScreens: ReadonlyArray<Scenario> = [
  { name: "main-conversation" },
  {
    name: "main-code",
    setup: async (app) => {
      const code = await app.waitFor("#root main pre")
      await app.sleep(800)
      code.scrollIntoView({ block: "center" })
    },
  },
  { name: "main-row-hover", hover: "a[href='/thread/decoy-6']" },
  { name: "main-inbox", setup: (app) => app.showInbox() },
  { name: "main-home", path: "/" },
  { name: "main-projects", path: "/projects" },
  {
    name: "main-pull-requests",
    path: "/pull-requests",
    overrides: {
      "projects.repositoryPullRequests": {
        result: [
          {
            repository: "hinacode/hinacode",
            folder: null,
            host: "github",
            pullRequests: Object.values(pullRequests).map((each) => ({
              url: each.url,
              number: each.number,
              title: each.title,
              status: each.status,
              checks: each.checks,
              review: each.review,
              author: "hina",
              headRefName: each.headRefName,
              baseRefName: each.baseRefName,
              additions: each.additions,
              deletions: each.deletions,
              updatedAt: "@ago:2h",
              viewerIsAuthor: true,
              viewerReviewRequested: false,
            })),
          },
        ],
      },
      ...pullRequestOverrides,
    },
    setup: async (app) => {
      const row = await app.waitFor("[data-pull-request-row]")
      if (row instanceof HTMLElement) row.click()
    },
  },
  {
    name: "main-approval",
    mainStatus: "awaiting_approval",
    pending: {
      approvals: [
        {
          id: "approval-1",
          threadId: "$MAIN",
          provider: "claude",
          kind: "command",
          title: "Run a command",
          detail: "pnpm exec playwright test --project=chromium relay.spec.ts",
        },
      ],
    },
  },
  {
    name: "main-question",
    mainStatus: "awaiting_approval",
    pending: {
      questions: [
        {
          id: "question-1",
          threadId: "$MAIN",
          provider: "claude",
          questions: [
            {
              id: "q1",
              header: "Old clients",
              question: "What should happen when a v1 client connects?",
              options: [
                { label: "Close with a clear error", description: "The app tells the user to update." },
                { label: "Fall back to v1", description: "Keeps the connection, without encryption." },
              ],
              multiSelect: false,
              allowsText: true,
              secret: false,
            },
          ],
        },
      ],
    },
  },
  { name: "main-diff", overrides: changes, setup: (app) => app.showView("changes") },
  { name: "main-details", setup: (app) => app.showView("details") },
  { name: "main-terminal", overrides: terminals, setup: (app) => app.openTerminal() },
  { name: "main-palette", setup: (app) => app.openPalette("") },
  { name: "main-commands", setup: (app) => app.openPalette(">") },
  { name: "main-menu", setup: (app) => app.contextMenu("a[href='/thread/decoy-6']") },
  { name: "main-dialog", setup: (app) => app.openAddProject() },
  { name: "main-shortcuts", setup: (app) => app.openShortcuts() },
  { name: "main-pipelines", path: "/pipelines", overrides: pipelines },
  { name: "main-narrow", width: 760 },
  ...(["general", "appearance", "keybindings", "providers", "routines", "experimental"] as const).map(
    (page): Scenario => ({ name: `settings-${page}`, path: `/settings?page=${page}` }),
  ),
]
