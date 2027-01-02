import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { Environments, Thread } from "../../shared/domain.ts"
import "../index.css"
import { useCloud, useThreadEnvironment } from "../lib/environments.ts"
import { useThreads } from "../stores/threads.ts"
import { ResetDialog } from "./ResetDialog.tsx"

const environments: Environments = {
  clouds: [
    {
      id: "machine-1",
      name: "studio",
      host: "studio.relay.example",
      port: 7420,
      relay: "studio.relay.example",
      source: "relay",
      createdAt: "2026-11-01T00:00:00.000Z",
      status: "connected",
      lastSeenAt: null,
    },
  ],
}

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "environments.list") return { result: environments } as never
    if (method === "projects.list") {
      return {
        result: [
          {
            id: "project-1",
            name: "web",
            rootPath: "/web",
            setupScript: null,
            createdAt: "2026-11-01T00:00:00.000Z",
            updatedAt: "2026-11-01T00:00:00.000Z",
            environmentId: "machine-1",
          },
        ],
      } as never
    }
    if (method === "threads.reset") return { error: { tag: "SchemaError", message: "Unknown method" } }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

function LoadedResetDialog({ thread }: { thread: Thread }) {
  const machine = useCloud(useThreadEnvironment(thread.id))
  return machine && <ResetDialog thread={thread} open onOpenChange={() => {}} />
}

test("a machine that does not know reset is named as needing an update", async () => {
  const thread = { id: "thread-1", projectId: "project-1" } as Thread
  useThreads.setState({ byId: { [thread.id]: thread }, drafts: {}, sidechats: {} })
  await render(<LoadedResetDialog thread={thread} />)
  await page.getByRole("button", { name: "Reset" }).click()
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("studio runs an older HinaCode that can't reset conversations. Update it and try again.")
})
