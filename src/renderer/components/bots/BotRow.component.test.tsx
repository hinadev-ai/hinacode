import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { Environments, Project } from "../../../shared/domain.ts"
import "../../index.css"
import { BotRow } from "./BotRow.tsx"

const at = "2026-12-01T00:00:00.000Z"

const onCloud = (icon: string | null): Project => ({
  id: "billing",
  name: "Billing",
  rootPath: "/billing",
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  environmentId: "studio",
  linearReview: false,
  folderIds: [],
  kind: "bot",
  actions: [],
  icon,
})

const environments: Environments = {
  clouds: [
    {
      id: "studio",
      name: "Studio",
      host: "studio.example",
      port: 443,
      relay: null,
      source: "pairing",
      createdAt: at,
      status: "unauthorized",
      lastSeenAt: at,
    },
  ],
}

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "environments.list") return { result: environments }
    if (method === "projects.list") return { result: [] }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const open = async (bot: Project) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotRow
          overview={{ project: bot, chat: undefined, status: { state: "idle", threads: 0 }, activity: at }}
          focusAfterRemoval={{ current: null }}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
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

const cloudMark = () => page.getByTitle(/Studio/)
const icon = () => document.querySelector("[data-project-icon]")?.getAttribute("data-project-icon") ?? null

test.each([
  ["coin", "coin"],
  [null, null],
  ["hologram", null],
])("a project on a cloud with icon %j keeps the cloud's mark and its warning", async (chosen, shown) => {
  await open(onCloud(chosen))
  await expect.element(cloudMark()).toBeVisible()
  await expect.element(cloudMark()).toHaveAttribute("data-needs-you", "true")
  expect(icon()).toBe(shown)
})
