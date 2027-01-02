import { expect } from "@playwright/test"
import { leave } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { callTool } from "../support/mcp.ts"
import { rpc } from "../support/rpc.ts"

const editorOf = (page: Parameters<typeof rpc>[0], title: string) => page.getByRole("textbox", { name: title })

Given("the agent opens a document {string} that says {string}", async ({ app, agent }, title: string, body: string) => {
  if (!agent.connection) throw new Error("no agent is connected; add the Given step")
  const published = await callTool(agent.connection, "publish_document", {
    title,
    markdown: `# ${title}\n\n${body}\n`,
    auto_open: true,
  })
  expect(published.isError).toBe(false)
  await expect(editorOf(app.page, title)).toContainText(body)
})

When(
  /^I type "(.*)" at the end of the document "(.*)" and (close the window|quit the app|reload the page)$/,
  async ({ app }, text: string, title: string, how: string) => {
    await editorOf(app.page, title).getByRole("paragraph").last().click()
    await app.page.keyboard.press("End")
    await app.page.keyboard.type(text)
    await leave(app, how)
  },
)

Then("the document {string} says {string}", async ({ app }, title: string, text: string) => {
  const artifacts = await rpc(app.page, "artifacts.list", undefined)
  const { id } = artifacts.find((artifact) => artifact.title === title)!
  await expect.poll(async () => (await rpc(app.page, "artifacts.readDocument", { id })).markdown).toContain(text)
})
