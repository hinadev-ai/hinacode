import { Schema } from "effect"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Opener } from "../../shared/domain.ts"
import "../index.css"
import { OpenWithSubmenu } from "./OpenWith.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./ui/dropdown-menu.tsx"

const openers: ReadonlyArray<Opener> = [
  { id: "cursor", name: "Cursor", opensFiles: true, opensRemote: true, icon: null },
  { id: "sublime", name: "Sublime Text", opensFiles: true, opensRemote: false, icon: null },
]

const opened: Array<unknown> = []
const settings = Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings)

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "shell.openers") return { result: openers }
    if (method === "clientSettings.get" || method === "clientSettings.set") return { result: settings }
    if (method === "shell.openWith") {
      opened.push(payload)
      return { result: undefined }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const openMenu = async (environmentId: string | null) => {
  const screen = await render(
    <DropdownMenu>
      <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <OpenWithSubmenu target={{ path: "/srv/app", kind: "folder", environmentId }} />
      </DropdownMenuContent>
    </DropdownMenu>,
  )
  await page.getByRole("button", { name: "Menu" }).click()
  await page.getByRole("menuitem", { name: "Open with" }).click()
  await expect.element(page.getByRole("menuitem", { name: "Cursor" })).toBeVisible()
  return screen
}

test("a folder on this machine lists every app and Show in folder", async () => {
  const screen = await openMenu(null)
  await expect.element(page.getByRole("menuitem", { name: "Sublime Text" })).toBeVisible()
  await expect.element(page.getByRole("menuitem", { name: "Show in folder" })).toBeVisible()
  await screen.unmount()
})

test("a folder on another machine lists only editors with an SSH remote and says which machine", async () => {
  await openMenu("env-1")
  expect(page.getByRole("menuitem", { name: "Sublime Text" }).query()).toBeNull()
  expect(page.getByRole("menuitem", { name: "Show in folder" }).query()).toBeNull()
  await page.getByRole("menuitem", { name: "Cursor" }).click()
  await expect
    .poll(() => opened)
    .toStrictEqual([{ path: "/srv/app", kind: "folder", environmentId: "env-1", opener: "cursor" }])
})
