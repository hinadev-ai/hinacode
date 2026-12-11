import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import "../index.css"
import { selectThreadTabs, usePanelTabs } from "../stores/panelTabs.ts"
import { useUi } from "../stores/ui.ts"
import { PullRequestLink } from "./PullRequestLink.tsx"

const bridge: HinacodeBridge = {
  rpc: async (method) => ({ error: { tag: "NotStubbed", message: method } }),
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const url = "https://github.com/o/r/pull/7"

test("a plain click opens the pull request in the thread, a mod-click leaves it to the browser", async () => {
  document.addEventListener("click", (event) => event.preventDefault())
  const rootRoute = createRootRoute()
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/thread/$threadId",
    component: () => (
      <PullRequestLink href={url} pullRequest={{ owner: "o", name: "r", number: 7 }}>
        o/r#7
      </PullRequestLink>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([threadRoute]),
    history: createMemoryHistory({ initialEntries: ["/thread/thread"] }),
  })
  await render(<RouterProvider router={router} />)
  const link = page.getByRole("link", { name: "o/r#7" })

  await link.click({ modifiers: ["ControlOrMeta"] })
  const openTabs = () => selectThreadTabs("thread")(usePanelTabs.getState()).tabs.map((surface) => surface.id)
  expect(openTabs()).toStrictEqual([])

  await link.click()
  await expect.poll(openTabs).toStrictEqual([`pull-request:${url}`])
  expect(useUi.getState().sidePanelViews.thread).toBe("pullRequests")
})
