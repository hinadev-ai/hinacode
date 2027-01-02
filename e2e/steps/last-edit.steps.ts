import { expect } from "@playwright/test"
import { type HinacodeApp, leave } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { callTool, type McpConnection } from "../support/mcp.ts"
import { rpc } from "../support/rpc.ts"

const publish = async (connection: McpConnection | null, tool: string, input: Record<string, unknown>) => {
  if (!connection) throw new Error("no agent is connected; add the Given step")
  const published = await callTool(connection, tool, { ...input, auto_open: true })
  expect(published.isError, published.text).toBe(false)
}

const artifactId = async (app: HinacodeApp, title: string) => {
  const artifacts = await rpc(app.page, "artifacts.list", undefined)
  return artifacts.find((artifact) => artifact.title === title)!.id
}

Given(
  "the agent opens a spreadsheet {string} with {string} in its first cell",
  async ({ app, agent }, title: string, input: string) => {
    await publish(agent.connection, "publish_sheet", {
      title,
      tabs: [{ id: "one", name: "One", cells: { A1: { input } } }],
    })
    await expect(app.page.locator("[data-sheet-grid] canvas").filter({ visible: true }).first()).toBeVisible()
    await expect(app.page.getByRole("textbox", { name: "Formula bar" })).toHaveValue(input)
  },
)

When(
  /^I replace the first cell of the spreadsheet with "(.*)" and (close the window|reload the page)$/,
  async ({ app }, value: string, how: string) => {
    await app.page.getByRole("textbox", { name: "Formula bar" }).fill(value)
    await app.page.keyboard.press("Enter")
    await leave(app, how)
  },
)

Then("the first cell of the spreadsheet {string} is {string}", async ({ app }, title: string, value: string) => {
  const id = await artifactId(app, title)
  await expect
    .poll(async () => (await rpc(app.page, "artifacts.readSheet", { id })).workbook.tabs[0]?.cells["A1"]?.input)
    .toBe(value)
})

Given("the agent opens a whiteboard {string} with one box", async ({ app, agent }, title: string) => {
  const box = { id: "box", type: "rectangle", x: 0, y: 0, width: 200, height: 120 }
  await publish(agent.connection, "publish_whiteboard", {
    title,
    elements: [{ ...box, backgroundColor: "#ffec99", fillStyle: "solid" }],
  })
  await expect(app.page.locator("canvas[data-whiteboard-canvas]")).toBeVisible()
})

When(/^I move the box and (close the window|reload the page)$/, async ({ app }, how: string) => {
  await app.page.locator("canvas[data-whiteboard-canvas]").click()
  await expect(app.page.getByRole("button", { name: "Ask", exact: true })).toBeEnabled()
  await app.page.keyboard.press("ArrowRight")
  await leave(app, how)
})

Then("the box on the whiteboard {string} has moved", async ({ app }, title: string) => {
  const id = await artifactId(app, title)
  await expect
    .poll(async () => (await rpc(app.page, "artifacts.readWhiteboard", { id })).scene.elements[0]?.x)
    .toBeGreaterThan(0)
})
