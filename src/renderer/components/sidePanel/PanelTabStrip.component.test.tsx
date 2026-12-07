import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useExplorer } from "../../stores/explorer.ts"
import { fileSurface, selectThreadTabs, usePanelTabs } from "../../stores/panelTabs.ts"
import { CloseTabsDialog } from "./CloseTabsDialog.tsx"
import { PanelTabStrip } from "./PanelTabStrip.tsx"

const ROOT = "/code/demo"
const thread = { id: "thread-1" } as Thread

const kept = fileSurface({ root: ROOT, path: "src/a.ts", mode: "kept" })
const preview = fileSurface({ root: ROOT, path: "src/b.ts", mode: "preview" })

beforeEach(async () => {
  await page.viewport(1280, 900)
  useExplorer.setState({ byRoot: {} })
  usePanelTabs.setState({
    closeRequest: null,
    threads: { [thread.id]: { tabs: [kept, preview], selected: { files: preview.id }, closed: [] } },
  })
})

const renderStrip = () =>
  render(
    <>
      <PanelTabStrip thread={thread} host="files" />
      <CloseTabsDialog threadId={thread.id} />
    </>,
  )

const tab = (name: string) => page.getByRole("tab", { name })
const fontStyle = (name: string) => getComputedStyle(tab(name).getByText(name).element()).fontStyle
const openTabs = () =>
  selectThreadTabs(thread.id)(usePanelTabs.getState()).tabs.map((surface) =>
    surface.kind === "file" ? surface.path : surface.id,
  )

test("lists the thread's tabs and marks the shown one selected", async () => {
  await renderStrip()
  await expect.element(page.getByRole("tablist", { name: "Open tabs" })).toBeVisible()
  await expect.element(tab("b.ts")).toHaveAttribute("aria-selected", "true")
  await expect.element(tab("a.ts")).toHaveAttribute("aria-selected", "false")
})

test("shows the preview tab's title in italics until a double click keeps it", async () => {
  await renderStrip()
  expect(fontStyle("b.ts")).toBe("italic")
  expect(fontStyle("a.ts")).toBe("normal")

  await tab("b.ts").dblClick()

  await expect.poll(() => fontStyle("b.ts")).toBe("normal")
})

test("a middle click closes the tab", async () => {
  await renderStrip()
  await userEvent.click(tab("a.ts"), { button: "middle" })
  await expect.element(tab("a.ts")).not.toBeInTheDocument()
  expect(openTabs()).toStrictEqual(["src/b.ts"])
})

test("ArrowRight selects and focuses the next tab, wrapping at the end", async () => {
  await renderStrip()
  await tab("a.ts").click()
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(tab("b.ts")).toHaveAttribute("aria-selected", "true")
  await expect.element(tab("b.ts")).toHaveFocus()

  await userEvent.keyboard("{ArrowRight}")
  await expect.element(tab("a.ts")).toHaveAttribute("aria-selected", "true")
})

test("Delete on a tab with unsaved edits asks first, and Discard closes it", async () => {
  useExplorer.getState().setUnsaved(ROOT, "src/a.ts", "base")
  await renderStrip()
  await tab("a.ts").click()
  await userEvent.keyboard("{Delete}")

  const dialog = page.getByRole("alertdialog")
  await expect.element(dialog.getByRole("heading")).toHaveTextContent("Discard unsaved changes to a.ts?")
  expect(openTabs()).toStrictEqual(["src/a.ts", "src/b.ts"])

  await dialog.getByRole("button", { name: "Discard" }).click()

  await expect.element(tab("a.ts")).not.toBeInTheDocument()
  expect(openTabs()).toStrictEqual(["src/b.ts"])
  expect(useExplorer.getState().byRoot[ROOT]?.unsaved).toStrictEqual({})
})
