import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { expect, test, vi } from "vitest"
import { cdp, page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import "../../index.css"
import { SettingsNav } from "./SettingsNav.tsx"

vi.stubGlobal("hinacode", {
  rpc: async (method: string) => ({ error: { tag: "NotStubbed", message: method } }),
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
})

test("Enter confirms an IME conversion in the search, and the next Enter opens the first result", async () => {
  const rootRoute = createRootRoute()
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsNav })
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/settings?page=apps"] }),
  })
  await router.load()
  await render(<RouterProvider router={router} />)
  const openPage = () => (router.state.location.search as { page?: string }).page

  const search = page.getByRole("searchbox", { name: "Search settings" })
  await search.click()
  await cdp().send("Input.imeSetComposition", { text: "exp", selectionStart: 3, selectionEnd: 3 })
  await expect.element(page.getByRole("button", { name: "Experimental" })).toBeVisible()
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 229 }
  await cdp().send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...enter })
  await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...enter })
  await cdp().send("Input.insertText", { text: "exp" })
  await expect.element(search).toHaveValue("exp")
  expect(openPage()).toBe("apps")

  await userEvent.keyboard("{Enter}")
  await expect.poll(openPage).toBe("experimental")
})
