import { expect, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { openArtifactStore } from "../../packages/artifacts/src/store.ts"
import type { HinacodeApp } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { Seed, SEEDED_AT } from "../support/seed.ts"

const PROJECT = "Studio"

const conversation = (page: Page) => page.locator(`[role=region][aria-label="${PROJECT}"]`)
const sidePanel = (page: Page) => page.locator("[data-side-panel]")
const floating = (page: Page) => page.locator("[data-floating-artifact]")
const beside = (page: Page) => sidePanel(page).locator("[data-thread-pane]")
const thread = (page: Page) => floating(page).locator("[data-floating-thread]")
const message = (page: Page) => thread(page).getByRole("combobox", { name: "Message", exact: true })
const projectMessage = (page: Page) => conversation(page).locator("[data-composer-form] [contenteditable=true]")
const tile = (page: Page, title: string) =>
  sidePanel(page).locator("button", { hasText: title }).filter({ visible: true })

const scrollTop = (page: Page) =>
  conversation(page).evaluate((region) => {
    const scrollers = [...region.querySelectorAll<HTMLElement>("*")].filter(
      (element) =>
        element.scrollHeight > element.clientHeight + 100 && getComputedStyle(element).overflowY !== "visible",
    )
    return Math.max(0, ...scrollers.map((element) => element.scrollTop))
  })

const openProject = async (app: HinacodeApp) => {
  await app.reload()
  await app.page.setViewportSize({ width: 1440, height: 900 })
  await app.page
    .getByRole("navigation", { name: "Projects, folders and threads" })
    .getByRole("link", { name: /^Projects/ })
    .click()
  await app.page
    .getByRole("main")
    .getByRole("list", { name: "Projects", exact: true })
    .getByText(PROJECT, { exact: true })
    .click()
}

const keptScroll = new WeakMap<HinacodeApp, number>()

Given(
  "a project whose thread {string} made the documents {string} and {string}",
  async ({ activityApp: app, repo }, title: string, first: string, second: string) => {
    const seed = new Seed(app.dbPath)
    const folderId = seed.project({ name: "film", rootPath: repo })
    const rootPath = join(app.userData, "bots", PROJECT)
    mkdirSync(rootPath, { recursive: true })
    const projectId = seed.project({ name: PROJECT, rootPath, kind: "bot", folderIds: [folderId] })
    const chatId = seed.thread({ projectId, title: PROJECT })
    const threadId = seed.thread({
      projectId: folderId,
      title,
      ownerProjectId: projectId,
      createdBy: `thread:${chatId}`,
    })
    const said = { completedAt: SEEDED_AT, createdAt: SEEDED_AT, usage: null, forkPoint: null }
    for (let index = 0; index < 30; index++)
      seed.message({
        ...said,
        id: `talk-${index}`,
        threadId: chatId,
        role: index % 2 === 0 ? "user" : "assistant",
        parts: [{ type: "text", text: `Note ${index} about the film.` }],
      })
    const store = openArtifactStore(join(app.userData, "artifacts"))
    const made: Array<string> = []
    for (const name of [first, second]) {
      const artifact = await store.publish({ kind: "document", title: name, markdown: `# ${name}\n`, threadId })
      made.push(`@artifact:${artifact.id}`)
      seed.message({
        ...said,
        id: `made-${name}`,
        threadId,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            callId: `publish-${name}`,
            name: "mcp__hinacode__publish_document",
            input: { title: name, markdown: `# ${name}\n` },
            output: `Published document ${artifact.id} version ${artifact.version}: "${name}". The developer can open it.`,
            status: "done",
          },
        ],
      })
    }
    await store.publish({ kind: "document", title: "Plan", markdown: "# Plan\n", threadId: chatId })
    const orphan = await store.publish({
      kind: "document",
      title: "Early notes",
      markdown: "# Early notes\n",
      threadId: "deleted-thread",
    })
    seed.message({
      ...said,
      id: "mention",
      threadId: chatId,
      role: "assistant",
      parts: [
        {
          type: "text",
          text: `The first ideas are in @artifact:${orphan.id}, and the thread made ${made.join(" and ")}.`,
        },
      ],
    })
    await openProject(app)
    await expect(tile(app.page, second)).toBeVisible()
  },
)

Given("I typed {string} in the project and scrolled up", async ({ activityApp: app }, text: string) => {
  await projectMessage(app.page).click()
  await app.page.keyboard.type(text)
  await conversation(app.page).getByText("Note 29 about the film.").hover()
  const end = await scrollTop(app.page)
  await app.page.mouse.wheel(0, -400)
  await expect.poll(() => scrollTop(app.page)).toBeLessThan(end - 200)
  let last = -1
  await expect
    .poll(async () => {
      const previous = last
      last = await scrollTop(app.page)
      return last === previous
    })
    .toBe(true)
  keptScroll.set(app, last)
})

Given("the window is narrow", async ({ activityApp: app }) => {
  await app.page.setViewportSize({ width: 820, height: 900 })
  await app.page.getByRole("button", { name: "Show thread details", exact: true }).click()
})

When("I open the artifact {string} from the project's panel", async ({ activityApp: app }, title: string) => {
  await tile(app.page, title).first().click()
  await expect(floating(app.page)).toBeVisible()
})

When("I open the card {string} in the floating thread", async ({ activityApp: app }, title: string) => {
  await thread(app.page)
    .getByRole("button", { name: `Open ${title}`, exact: true })
    .click()
})

When("I type {string} in the floating thread", async ({ activityApp: app }, text: string) => {
  await message(app.page).click()
  await app.page.keyboard.type(text)
})

When("I send {string} in the floating thread", async ({ activityApp: app }, text: string) => {
  await message(app.page).fill(text)
  await thread(app.page).getByRole("button", { name: "Send", exact: true }).click()
})

When("I press Escape", async ({ activityApp: app }) => {
  await app.page.keyboard.press("Escape")
})

When("I open the list of the thread's artifacts", async ({ activityApp: app }) => {
  await floating(app.page).getByRole("button", { name: "2 of 2", exact: true }).click()
  await expect(app.page.getByRole("menuitemradio")).toHaveCount(2)
})

When("I go to the previous artifact", async ({ activityApp: app }) => {
  await floating(app.page).getByRole("button", { name: "Previous artifact", exact: true }).click()
})

When("I show the thread", async ({ activityApp: app }) => {
  await floating(app.page).getByRole("button", { name: "Show thread", exact: true }).click()
})

When("I move the floating thread beside the project", async ({ activityApp: app }) => {
  await thread(app.page)
    .getByRole("button", { name: /elsewhere$/ })
    .click()
  await app.page.getByRole("menuitem", { name: "Open beside the project", exact: true }).click()
})

Then(
  "{string} floats over the page beside the thread {string} as {int} of {int}",
  async ({ activityApp: app }, title: string, threadTitle: string, position: number, total: number) => {
    await expect(floating(app.page).getByRole("textbox", { name: title, exact: true })).toBeVisible()
    await expect(thread(app.page).getByRole("heading", { name: threadTitle, exact: true })).toBeVisible()
    await expect(floating(app.page).getByRole("button", { name: `${position} of ${total}`, exact: true })).toBeVisible()
  },
)

Then("the card of {string} is marked as open", async ({ activityApp: app }, title: string) => {
  const open = thread(app.page).locator("[aria-current=true]")
  await expect(open).toHaveCount(1)
  await expect(open).toHaveAccessibleName(`Open ${title}`)
})

Then("the floating panel is still open", async ({ activityApp: app }) => {
  await expect(app.page.getByRole("menu")).toHaveCount(0)
  await expect(floating(app.page)).toBeVisible()
  await expect(floating(app.page)).not.toHaveAttribute("data-closed")
})

Then("the floating panel is closed", async ({ activityApp: app }) => {
  await expect(floating(app.page)).toHaveCount(0)
})

Then(
  "the project still has the draft {string} at the same scroll position",
  async ({ activityApp: app }, draft: string) => {
    await expect(projectMessage(app.page)).toHaveText(draft)
    expect(await scrollTop(app.page)).toBe(keptScroll.get(app))
  },
)

Then("the artifact {string} in the project's panel has the focus", async ({ activityApp: app }, title: string) => {
  await expect(tile(app.page, title).first()).toBeFocused()
})

Then("the floating thread has the draft {string}", async ({ activityApp: app }, draft: string) => {
  await expect(message(app.page)).toHaveText(draft)
})

Then("the floating thread is running", async ({ activityApp: app }) => {
  await expect(thread(app.page).getByRole("button", { name: "Stop", exact: true })).toBeVisible()
})

Then("only the artifact {string} shows", async ({ activityApp: app }, title: string) => {
  await expect(floating(app.page).getByRole("textbox", { name: title, exact: true })).toBeVisible()
  await expect(thread(app.page)).toHaveCount(0)
})

Then("only the floating thread shows", async ({ activityApp: app }) => {
  await expect(thread(app.page)).toBeVisible()
  await expect(floating(app.page).getByRole("button", { name: "Previous artifact", exact: true })).toBeHidden()
})

Then("the side panel's composer of {string} has the focus", async ({ activityApp: app }, title: string) => {
  const pane = sidePanel(app.page).getByRole("region", { name: title, exact: true })
  await expect(pane.getByRole("combobox", { name: "Message", exact: true })).toBeFocused()
})

Given("{string} is open beside the project", async ({ activityApp: app }, title: string) => {
  await sidePanel(app.page).getByRole("link", { name: title, exact: true }).click()
  await expect(beside(app.page).getByRole("heading", { name: title, exact: true })).toBeVisible()
})

When("I open the card {string} beside the project", async ({ activityApp: app }, title: string) => {
  await beside(app.page)
    .getByRole("button", { name: `Open ${title}`, exact: true })
    .click()
  await expect(floating(app.page)).toBeVisible()
})

When("I press {string} in the project window", async ({ activityApp: app }, chord: string) => {
  await app.page.keyboard.press(chord)
})

When("I press the model shortcut", async ({ activityApp: app }) => {
  await app.page.keyboard.press(process.platform === "darwin" ? "Meta+Control+m" : "Control+Alt+m")
})

When("I rename the thread from the command palette", async ({ activityApp: app }) => {
  await app.page.keyboard.press("ControlOrMeta+Shift+p")
  await app.page.keyboard.type("Rename")
  await app.page
    .getByRole("option", { name: /^Rename/ })
    .first()
    .click()
})

When("I delete the open artifact", async ({ activityApp: app }) => {
  await floating(app.page)
    .getByRole("button", { name: /^Actions for/ })
    .first()
    .click()
  await app.page.getByRole("menuitem", { name: "Delete", exact: true }).click()
})

When("I open the mention of {string} in the project", async ({ activityApp: app }, title: string) => {
  await conversation(app.page)
    .getByRole("button", { name: `@${title}`, exact: true })
    .click()
})

When("I ask the agent about the open document", async ({ activityApp: app }) => {
  await floating(app.page).getByRole("button", { name: "Ask agent", exact: true }).click()
})

Then("the find bar in the floating panel has the focus", async ({ activityApp: app }) => {
  await expect(thread(app.page).getByRole("search").locator("input")).toBeFocused()
})

Then("one title field is open, in the floating panel", async ({ activityApp: app }) => {
  const fields = app.page.locator("header input")
  await expect(fields).toHaveCount(1)
  await expect(thread(app.page).locator("header input")).toBeFocused()
})

Then("a terminal is open beside the project", async ({ activityApp: app }) => {
  await expect(beside(app.page).locator(".wterm")).toBeVisible()
})

Then("the floating panel shows {string}", async ({ activityApp: app }, title: string) => {
  await expect(floating(app.page).getByRole("textbox", { name: title, exact: true })).toBeVisible()
})

Then(
  "the floating panel shows {string} and says that its thread is gone",
  async ({ activityApp: app }, title: string) => {
    await expect(floating(app.page).getByRole("textbox", { name: title, exact: true })).toBeVisible()
    await expect(floating(app.page).getByRole("note")).toHaveText(
      "The thread this artifact came from no longer exists.",
    )
    await expect(thread(app.page)).toHaveCount(0)
  },
)

Given("I typed {string} in the project", async ({ activityApp: app }, text: string) => {
  await projectMessage(app.page).click()
  await app.page.keyboard.type(text)
})

Then("the project's draft is still {string}", async ({ activityApp: app }, draft: string) => {
  await expect(projectMessage(app.page)).toHaveText(draft)
})

Then("the open document offers no way to ask the agent", async ({ activityApp: app }) => {
  await expect(floating(app.page).getByRole("button", { name: /^Comments/ })).toBeVisible()
  await expect(floating(app.page).getByRole("button", { name: "Ask agent", exact: true })).toHaveCount(0)
})

When("I hide the thread", async ({ activityApp: app }) => {
  await floating(app.page).getByRole("button", { name: "Hide thread", exact: true }).click()
  await expect(thread(app.page)).toHaveCount(0)
})

Then("the button that shows the thread reads {string}", async ({ activityApp: app }, label: string) => {
  await expect(floating(app.page).getByRole("button", { name: "Show thread", exact: true })).toHaveText(label)
})

Then(
  "the composer of the floating thread has the focus and a draft about {string}",
  async ({ activityApp: app }, title: string) => {
    await expect(message(app.page)).toBeFocused()
    await expect(message(app.page)).toContainText(title)
  },
)

Given("the project's panel shows all artifacts", async ({ activityApp: app }) => {
  await sidePanel(app.page).getByRole("button", { name: "Open a tab", exact: true }).click()
  await app.page.getByRole("menuitem", { name: "Artifacts" }).click()
  await expect(sidePanel(app.page).getByRole("tab", { name: "Artifacts" })).toHaveAttribute("aria-selected", "true")
})

When("I open the floating thread as a full page", async ({ activityApp: app }) => {
  await thread(app.page)
    .getByRole("button", { name: /elsewhere$/ })
    .click()
  await app.page.getByRole("menuitem", { name: "Open as full page", exact: true }).click()
  await expect(floating(app.page)).toHaveCount(0)
})

Then("no side panel covers the page", async ({ activityApp: app }) => {
  await expect(sidePanel(app.page)).toHaveCount(0)
})

When("I open the card {string} on the thread's page", async ({ activityApp: app }, title: string) => {
  await app.page
    .getByRole("main")
    .getByRole("button", { name: `Open ${title}`, exact: true })
    .click()
})

Then("the side panel shows the document {string}", async ({ activityApp: app }, title: string) => {
  await expect(sidePanel(app.page).getByRole("heading", { level: 1, name: title })).toBeVisible()
})

Given("the thread {string} is archived", async ({ activityApp: app }, title: string) => {
  const db = new DatabaseSync(app.dbPath)
  db.prepare("UPDATE thread SET status = 'archived' WHERE title = ?").run(title)
  db.close()
  await openProject(app)
})

Then("the floating thread offers to reopen it", async ({ activityApp: app }) => {
  await expect(
    thread(app.page)
      .getByRole("button", { name: /^Reopen/ })
      .first(),
  ).toBeVisible()
})

Then("that terminal has the focus", async ({ activityApp: app }) => {
  await expect.poll(() => app.page.evaluate(() => document.activeElement?.closest(".wterm") !== null)).toBe(true)
})

Then("the list of models is open", async ({ activityApp: app }) => {
  await expect(app.page.getByRole("combobox", { name: "Search models" })).toBeVisible()
})

Then("the thread's page shows its changes", async ({ activityApp: app }) => {
  const views = app.page.getByRole("tablist", { name: "Thread views", exact: true })
  await expect(views.getByRole("tab", { name: "Changes", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(app.page.locator("h1", { hasText: "Write the film" })).toBeVisible()
})

Then("the project's own terminal is open", async ({ activityApp: app }) => {
  await expect(conversation(app.page).locator(".wterm")).toBeVisible()
  await expect(beside(app.page)).toHaveCount(0)
})

Then("the project has no find bar", async ({ activityApp: app }) => {
  await expect(projectMessage(app.page)).toBeVisible()
  await expect(conversation(app.page).getByRole("search")).toHaveCount(0)
})

const showContext = (app: HinacodeApp) => sidePanel(app.page).getByRole("tab", { name: "Context", exact: true }).click()
const instructions = (page: Page) => page.getByRole("dialog", { name: "Instructions", exact: true })

Given("the project's panel shows its context", async ({ activityApp: app }) => {
  await showContext(app)
})

When("I edit the project's instructions and type {string}", async ({ activityApp: app }, text: string) => {
  await sidePanel(app.page)
    .getByRole("button", { name: /^Instructions/ })
    .click()
  await instructions(app.page).getByRole("button", { name: "Edit INSTRUCTIONS.md", exact: true }).click()
  await expect(instructions(app.page).getByRole("textbox")).toBeFocused()
  await app.page.keyboard.type(text)
})

When("I click outside the dialog and press Escape", async ({ activityApp: app }) => {
  await app.page.mouse.click(300, 850)
  await app.page.keyboard.press("Escape")
})

Then("the instructions still say {string} and have the focus", async ({ activityApp: app }, text: string) => {
  const editor = instructions(app.page).getByRole("textbox")
  await expect(editor).toHaveValue(text)
  await expect(editor).toBeFocused()
})

When("I save the instructions", async ({ activityApp: app }) => {
  await instructions(app.page).getByRole("button", { name: "Save", exact: true }).click()
})

Then("the instructions read {string}", async ({ activityApp: app }, text: string) => {
  await expect(instructions(app.page).getByRole("textbox")).toHaveCount(0)
  await expect(instructions(app.page).getByText(text, { exact: true })).toBeVisible()
})

When("I pin {string} from the list of files", async ({ activityApp: app }, title: string) => {
  await sidePanel(app.page)
    .getByRole("button", { name: `Actions for ${title}`, exact: true })
    .click()
  await app.page.getByRole("menuitem", { name: "Pin", exact: true }).click()
  await expect(sidePanel(app.page).getByRole("button", { name: `Unpin ${title}`, exact: true })).toBeVisible()
})

When("the window reloads on the project's context", async ({ activityApp: app }) => {
  await openProject(app)
  await showContext(app)
})

When("I open the pinned {string}", async ({ activityApp: app }, title: string) => {
  await sidePanel(app.page)
    .getByRole("region", { name: "Pinned", exact: true })
    .getByRole("button", { name: title, exact: true })
    .click()
})
