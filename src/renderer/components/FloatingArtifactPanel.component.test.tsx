import { RegistryProvider } from "@effect/atom-react"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Artifact } from "../../shared/artifact.ts"
import type { HinacodeBridge } from "../../shared/contract.ts"
import "../index.css"
import { useDrafts } from "../stores/drafts.ts"
import { useProjectPanels } from "../stores/projectPanels.ts"
import { FloatingArtifactPanel } from "./FloatingArtifactPanel.tsx"

const at = "2026-12-01T00:00:00.000Z"
const host = "coordinator"

const artifact: Artifact = {
  id: "art-1",
  title: "Storyboard",
  kind: "page",
  version: 1,
  entry: "index.html",
  files: [{ path: "index.html", type: "text/html", size: 10 }],
  threadId: "deleted-thread",
  createdAt: at,
  updatedAt: at,
}

type Reply = Awaited<ReturnType<HinacodeBridge["rpc"]>>

let list: () => Promise<Reply>

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "artifacts.list") return list()
    if (method === "environments.list") return { result: { clouds: [] } }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(async () => {
  await page.viewport(1280, 900)
  useDrafts.setState({ byThreadId: {} })
  useProjectPanels.setState({ floating: null, lastFloating: null, hostId: host })
  useProjectPanels.getState().float({ artifactId: artifact.id, threadId: "deleted-thread" })
})

const open = () =>
  render(
    <RegistryProvider>
      <FloatingArtifactPanel hostId={host} />
    </RegistryProvider>,
  )

const panel = page.getByRole("dialog")
const closeButton = panel.getByRole("button", { name: "Close", exact: true })

test("the panel can be closed while its artifact is still loading", async () => {
  list = () => new Promise(() => {})
  await open()

  await expect.element(panel.getByLabelText("Loading artifacts…")).toBeVisible()
  await closeButton.click()
  await expect.element(panel).not.toBeInTheDocument()
})

test("a failed load says why, and a retry shows the artifact", async () => {
  list = async () => ({ error: { tag: "Failed", message: "The disk is full" } })
  await open()

  await expect.element(panel.getByRole("alert")).toMatchTextContent(/The disk is full/)
  await expect.element(closeButton).toBeVisible()

  list = async () => ({ result: [artifact] })
  await panel.getByRole("button", { name: "Retry" }).click()
  await expect.element(panel.getByRole("button", { name: "Storyboard", exact: true })).toBeVisible()
  await expect.element(panel.getByRole("alert")).not.toBeInTheDocument()
})

test("an artifact without its thread offers no way to ask the agent, and the project's draft stays as it was", async () => {
  useDrafts.getState().setText(host, "Half a thought")
  list = async () => ({ result: [artifact] })
  await open()

  await expect.element(panel.getByRole("note")).toBeVisible()
  await expect.element(panel.getByRole("button", { name: /^Comments/ })).toBeVisible()
  await expect.element(panel.getByRole("button", { name: "Ask agent" })).not.toBeInTheDocument()
  await closeButton.click()
  await expect.element(panel).not.toBeInTheDocument()
  expect(useDrafts.getState().byThreadId[host]?.text).toBe("Half a thought")
})
