import { expect, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { HinacodeApp } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { Seed, SEEDED_AT } from "../support/seed.ts"

const conversation = (page: Page) => page.getByRole("main").getByRole("region", { name: "Billing", exact: true })
const panel = (page: Page) => page.getByRole("complementary", { name: "Thread details", exact: true })
const pane = (page: Page) => panel(page).locator("[data-thread-pane]")
const composer = (page: Page, side: "project" | "thread") =>
  (side === "project" ? conversation(page) : pane(page)).getByRole("combobox", { name: "Message", exact: true })
const stopButton = (page: Page, side: "project" | "thread") =>
  (side === "project" ? conversation(page) : pane(page)).getByRole("button", { name: "Stop", exact: true })
const separator = (page: Page) => panel(page).getByRole("separator", { name: "Resize thread details", exact: true })
const widthOf = async (page: Page) => Number(await separator(page).getAttribute("aria-valuenow"))

const send = async (page: Page, side: "project" | "thread", text: string) => {
  await composer(page, side).fill(text)
  await (side === "project" ? conversation(page) : pane(page))
    .getByRole("button", { name: "Send", exact: true })
    .click()
}

const openProject = async (app: HinacodeApp) => {
  await app.page.setViewportSize({ width: 1440, height: 900 })
  await app.page
    .getByRole("navigation", { name: "Projects, folders and threads" })
    .getByRole("link", { name: /^Projects/ })
    .click()
  await app.page
    .getByRole("main")
    .getByRole("list", { name: "Projects", exact: true })
    .getByText("Billing", { exact: true })
    .click()
  await expect(conversation(app.page)).toBeVisible()
}

Given(
  "an isolated project {string} that started the threads {string} and {string}",
  async ({ activityApp: app, repo }, name: string, first: string, second: string) => {
    const seed = new Seed(app.dbPath)
    const folderId = seed.project({ name: "ledger", rootPath: repo })
    const rootPath = join(app.userData, "bots", name)
    mkdirSync(rootPath, { recursive: true })
    const projectId = seed.project({ name, rootPath, kind: "bot", folderIds: [folderId] })
    const chatId = seed.thread({ projectId, title: name })
    const started = [first, second].map((title) => ({
      title,
      id: seed.thread({ projectId: folderId, title, ownerProjectId: projectId, createdBy: `thread:${chatId}` }),
    }))
    seed.message({
      id: "started",
      threadId: chatId,
      role: "assistant",
      parts: started.map(({ id, title }) => ({
        type: "tool_call",
        callId: `create-${id}`,
        name: "mcp__hinacode__create_thread",
        input: { title, project: folderId, prompt: title },
        output: `Created thread ${id} "${title}" and sent it the prompt.`,
        status: "done",
      })),
      createdAt: SEEDED_AT,
      completedAt: SEEDED_AT,
      usage: null,
      forkPoint: null,
    })
    await app.reload()
    await openProject(app)
  },
)

When("I open {string} from the project's thread list", async ({ activityApp: app }, title: string) => {
  await panel(app.page).getByRole("link", { name: title, exact: true }).click()
})

When("I open {string} from the project's messages", async ({ activityApp: app }, title: string) => {
  await conversation(app.page)
    .getByRole("link", { name: new RegExp(title) })
    .click()
})

When("I go back to the project's threads", async ({ activityApp: app }) => {
  await pane(app.page).getByRole("button", { name: "Back to threads", exact: true }).click()
})

When("I open the panel's thread as a full page", async ({ activityApp: app }) => {
  await pane(app.page).getByRole("button", { name: "Open as full page", exact: true }).click()
})

When("I go back in history", async ({ activityApp: app }) => {
  await app.page.keyboard.press("ControlOrMeta+[")
})

When("I send {string} to the project", async ({ activityApp: app }, text: string) => {
  await send(app.page, "project", text)
})

When("I send {string} to the panel's thread", async ({ activityApp: app }, text: string) => {
  await send(app.page, "thread", text)
})

When("I allow the request in the panel", async ({ activityApp: app }) => {
  await pane(app.page).getByRole("button", { name: "Allow", exact: true }).click()
})

When("I press stop in the panel's thread with the keyboard", async ({ activityApp: app }) => {
  await composer(app.page, "thread").focus()
  await app.page.keyboard.press("ControlOrMeta+Shift+c")
})

When("I type {string} in the panel's thread", async ({ activityApp: app }, text: string) => {
  await expect(composer(app.page, "thread")).toBeFocused()
  await app.page.keyboard.type(text)
})

When("I type {string} in the project", async ({ activityApp: app }, text: string) => {
  await composer(app.page, "project").click()
  await app.page.keyboard.type(text)
})

When("I open the panel tab {string} of the thread", async ({ activityApp: app }, name: string) => {
  await panel(app.page).getByRole("button", { name: "Open a tab", exact: true }).click()
  await app.page.getByRole("group", { name: "Migrate invoices" }).getByRole("menuitem", { name, exact: true }).click()
})

When("I press {string} in the panel", async ({ activityApp: app }, chord: string) => {
  await expect
    .poll(() => app.page.evaluate(() => document.activeElement?.closest("[data-side-panel]") != null))
    .toBe(true)
  await app.page.keyboard.press(chord.replace("Control", "ControlOrMeta"))
})

const givenWidths = new WeakMap<object, number>()

When("I widen the panel with the keyboard", async ({ activityApp: app }) => {
  const width = Math.round(await widthOf(app.page)) + 64
  givenWidths.set(app, width)
  await separator(app.page).focus()
  for (let step = 0; step < 4; step++) await app.page.keyboard.press("ArrowLeft")
  await expect.poll(() => widthOf(app.page)).toBe(width)
})

When("the project app restarts", async ({ activityApp: app }) => {
  await app.restart()
  await app.page.setViewportSize({ width: 1440, height: 900 })
})

Then(
  "the panel shows the thread {string} beside the conversation of {string}",
  async ({ activityApp: app }, title: string, project: string) => {
    await expect(pane(app.page).getByRole("heading", { level: 1, name: title })).toBeVisible()
    await expect(composer(app.page, "thread")).toBeVisible()
    await expect(app.page.getByRole("main").getByRole("region", { name: project, exact: true })).toBeVisible()
  },
)

Then("the panel lists the threads {string} and {string}", async ({ activityApp: app }, a: string, b: string) => {
  await expect(pane(app.page)).toHaveCount(0)
  for (const name of [a, b]) await expect(panel(app.page).getByRole("link", { name, exact: true })).toBeVisible()
})

Then("the row of {string} has the focus", async ({ activityApp: app }, name: string) => {
  await expect(panel(app.page).getByRole("link", { name, exact: true })).toBeFocused()
})

Then("the thread {string} fills the page", async ({ activityApp: app }, title: string) => {
  await expect(conversation(app.page)).toHaveCount(0)
  await expect(app.page.getByRole("main").getByRole("heading", { level: 1, name: title })).toBeVisible()
  await expect(app.page.getByRole("tab", { name: title, selected: true })).toBeVisible()
})

Then("the project is running", async ({ activityApp: app }) => {
  await expect(stopButton(app.page, "project")).toBeVisible()
})

Then("the panel's thread is not running", async ({ activityApp: app }) => {
  await expect(stopButton(app.page, "thread")).toHaveCount(0)
  await expect(pane(app.page).getByRole("button", { name: "Allow", exact: true })).toHaveCount(0)
})

Then("the panel's thread asks for an approval", async ({ activityApp: app }) => {
  await expect(pane(app.page).getByRole("button", { name: "Allow", exact: true })).toBeVisible()
  await expect(conversation(app.page).getByRole("button", { name: "Allow", exact: true })).toHaveCount(0)
})

Then("the panel's thread asks for the next approval", async ({ activityApp: app }) => {
  await expect(pane(app.page).getByRole("button", { name: "Allow", exact: true })).toBeVisible()
  await expect(pane(app.page).getByText("Edit .env")).toBeVisible()
})

Then(
  "the drafts are {string} in the project and {string} in the panel",
  async ({ activityApp: app }, project: string, thread: string) => {
    await expect(composer(app.page, "project")).toHaveText(project)
    await expect(composer(app.page, "thread")).toHaveText(thread)
  },
)

Then("the panel has the tab {string}", async ({ activityApp: app }, name: string) => {
  await expect(panel(app.page).getByRole("tab", { name, exact: true, selected: true })).toBeVisible()
})

Then("the panel has no tab {string}", async ({ activityApp: app }, name: string) => {
  await expect(panel(app.page).getByRole("tab", { name, exact: true })).toHaveCount(0)
})

Then("the panel has the width I gave it", async ({ activityApp: app }) => {
  await expect.poll(() => widthOf(app.page)).toBe(givenWidths.get(app))
})

When("I run the command {string} from the palette", async ({ activityApp: app }, name: string) => {
  await app.page.keyboard.press("ControlOrMeta+Shift+p")
  const palette = app.page.getByRole("dialog")
  await palette.getByRole("combobox", { name: "Search", exact: true }).pressSequentially(name)
  await palette.getByRole("option", { name }).first().click()
})

When("I hide the panel", async ({ activityApp: app }) => {
  await panel(app.page).getByRole("button", { name: "Hide thread details", exact: true }).click()
  await expect(panel(app.page)).toHaveCount(0)
})

When("I press the split button", async ({ activityApp: app }) => {
  await app.page.getByRole("button", { name: "Toggle split thread view", exact: true }).click()
})

When("the project window is {int} pixels wide", async ({ activityApp: app }, width: number) => {
  await app.page.setViewportSize({ width, height: 900 })
})

When("I select the Threads tab of the panel over the page", async ({ activityApp: app }) => {
  await app.page.getByRole("button", { name: "Show thread details", exact: true }).click()
  await app.page.getByRole("tab", { name: "Threads", exact: true }).click()
  await app.page.keyboard.press("Escape")
})

When("I pin the project's tab", async ({ activityApp: app }) => {
  await app.page.getByRole("tab", { name: "Billing", exact: true }).click({ button: "right" })
  await app.page.getByRole("menuitem", { name: "Pin tab", exact: true }).click()
})

When("I open the project to the side", async ({ activityApp: app }) => {
  await app.page.getByRole("tab", { name: "Billing", exact: true }).click({ button: "right" })
  await app.page.getByRole("menuitem", { name: "Open to the side", exact: true }).click()
})

When("I swap the two sides", async ({ activityApp: app }) => {
  await app.page.getByRole("button", { name: "Swap split panes", exact: true }).click()
})

const projectWindow = (app: HinacodeApp) =>
  app.page
    .context()
    .pages()
    .find((page) => page !== app.page)!

When("I move the project to its own window", async ({ activityApp: app }) => {
  const opened = app.page.context().waitForEvent("page")
  await conversation(app.page).getByRole("button", { name: "Open in new window", exact: true }).click()
  await opened
})

When("I open {string} from the messages in that window", async ({ activityApp: app }, title: string) => {
  await projectWindow(app)
    .getByRole("main")
    .getByRole("link", { name: new RegExp(title) })
    .first()
    .click()
})

Then("{string} has a window of its own", async ({ activityApp: app }, title: string) => {
  const context = app.page.context()
  await expect.poll(() => context.pages().length).toBe(3)
  await expect(
    context.pages()[2]!.getByRole("main").getByRole("heading", { level: 1, name: title, exact: true }),
  ).toBeVisible()
})
