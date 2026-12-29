import { RegistryContext } from "@effect/atom-react"
import { AtomRegistry } from "effect/reactivity"
import { expect, test } from "vitest"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { Project, Thread } from "../../shared/domain.ts"
import { useActivity } from "../stores/activity.ts"
import { useThreads } from "../stores/threads.ts"
import { useInboxCount } from "./DockBadge.tsx"

const project: Project = {
  id: "proj-inbox",
  kind: "folder",
  name: "hinacode",
  rootPath: "/repo/hinacode",
  setupScript: null,
  linearReview: false,
  actions: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

const thread: Thread = {
  id: "thread-inbox",
  projectId: "proj-inbox",
  worktreeId: null,
  title: "Streaming thread",
  provider: "claude",
  model: "claude-opus-4-6",
  effort: null,
  fastMode: false,
  accessMode: "auto",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "running",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "projects.list") return { result: [project] }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("useInboxCount does not re-render when useActivity updates on tool_call_started", async () => {
  useThreads.getState().replaceAll([thread])
  const registry = AtomRegistry.make()
  let renders = 0

  function Probe() {
    renders++
    return <span data-inbox-count={useInboxCount()} />
  }

  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <Probe />
    </RegistryContext.Provider>,
  )
  await expect.poll(() => document.querySelector("[data-inbox-count]")?.getAttribute("data-inbox-count")).toBe("0")

  const before = renders
  useActivity.getState().receive(thread.id, {
    type: "tool_call_started",
    callId: "c1",
    name: "Read",
    input: { file_path: "a.ts" },
  })
  useActivity.getState().receive(thread.id, {
    type: "tool_call_started",
    callId: "c2",
    name: "Edit",
    input: { file_path: "b.ts" },
  })
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  expect(renders).toBe(before)

  await screen.unmount()
  registry.dispose()
})
