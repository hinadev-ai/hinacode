import { expect, type Locator, type Page } from "@playwright/test"
import { Given, type Names, Then, When } from "../support/fixtures.ts"
import { rpc } from "../support/rpc.ts"
import { clickRowButton, sidebar, threadMenu } from "../support/ui.ts"

When("I start a new thread in {string}", async ({ app, names }, project: string) => {
  await app.page.getByRole("button", { name: `New thread in ${names.of(project)}`, exact: true }).click()
})

const composer = (page: Page) => page.getByRole("combobox", { name: "Message", exact: true })

const openThread = async (page: Page) => {
  const location = await page.evaluate(() => localStorage.getItem("hinacode.location"))
  const id = location?.match(/^\/thread\/([^/?]+)/)?.[1]
  const threads = await rpc(page, "threads.list", undefined)
  return threads.find((thread) => thread.id === id)
}

Given("the last page I was on no longer exists", async ({ app }) => {
  await app.page.evaluate(() => localStorage.setItem("hinacode.location", "/removed-page"))
})

Then("Home is open", async ({ app }) => {
  await expect.poll(() => app.page.evaluate(() => localStorage.getItem("hinacode.location"))).toBe("/")
  await expect(app.page.getByText("Run coding agents side by side on your local repositories.")).toBeVisible()
})

When("I start a chat from the sidebar", async ({ app }) => {
  await sidebar(app.page).getByRole("button", { name: "New chat", exact: true }).click()
})

Then("a new chat is open with the composer focused", async ({ app }) => {
  await expect(app.page.getByRole("heading", { level: 1, name: "New chat", exact: true })).toBeVisible()
  await expect(composer(app.page)).toBeFocused()
})

Then("the Chats section lists {string}", async ({ app }, title: string) => {
  const chats = sidebar(app.page).getByRole("region", { name: "Chats" })
  await expect(chats.getByRole("link", { name: title, exact: true })).toBeVisible()
  await expect(chats.getByRole("button", { name: "New chat" })).toBeVisible()
})

Then("a new thread is open with the composer focused", async ({ app }) => {
  await expect(app.page.getByRole("heading", { level: 1, name: "New thread", exact: true })).toBeVisible()
  await expect(composer(app.page)).toBeFocused()
})

Then("the sidebar does not list the open draft", async ({ app }) => {
  await expect.poll(async () => (await openThread(app.page))?.status).toBe("draft")
  const draft = await openThread(app.page)
  await expect(sidebar(app.page).getByRole("link", { name: draft?.title ?? "", exact: true })).toHaveCount(0)
})

Then("the sidebar lists the unsent thread {string}", async ({ app }, title: string) => {
  await expect(sidebar(app.page).getByRole("link", { name: title, exact: true })).toHaveAccessibleDescription("Draft")
})

When("I discard the unsent thread {string}", async ({ app }, title: string) => {
  await sidebar(app.page)
    .getByRole("button", { name: `Discard ${title}`, exact: true })
    .click()
})

When("I type {string} into the composer", async ({ app }, text: string) => {
  await composer(app.page).pressSequentially(text)
})

When("I open the thread {string} from the sidebar", async ({ app, names }, title: string) => {
  await sidebar(app.page)
    .getByRole("link", { name: names.of(title) })
    .click()
})

When("I move the thread {string} up with the keyboard", async ({ app, names }, title: string) => {
  await sidebar(app.page)
    .getByRole("button", { name: `Reorder ${names.of(title)}`, exact: true })
    .focus()
  await app.page.keyboard.press("Space")
  await app.page.keyboard.press("ArrowUp")
  await app.page.keyboard.press("Space")
})

When("I archive the thread {string} from its menu", async ({ app, names }, title: string) => {
  await threadMenu(app.page, names.of(title), "Archive")
})

When("I settle the thread {string} from its row", async ({ app, names }, title: string) => {
  await clickRowButton(sidebar(app.page), `Settle ${names.of(title)}`)
})

When("I open the sidebar tab {string}", async ({ app }, tab: string) => {
  await sidebar(app.page).getByRole("tab", { name: tab, exact: true }).click()
  await expect(openTab(app.page)).toHaveCount(1)
})

When("I expand the {word} threads", async ({ app }, shelf: string) => {
  await sidebar(app.page)
    .getByRole("button", { name: new RegExp(`^${shelf}`) })
    .click()
})

When("I undo from the toast", async ({ app }) => {
  await app.page.getByRole("button", { name: "Undo", exact: true }).click()
})

When("I unarchive the thread {string}", async ({ app, names }, title: string) => {
  await clickRowButton(sidebar(app.page), `Reopen ${names.of(title)}`)
})

When("I delete the thread {string} from its menu", async ({ app, names }, title: string) => {
  await threadMenu(app.page, names.of(title), "Delete…")
  const dialog = app.page.getByRole("dialog")
  await expect(dialog).toContainText(`"${names.of(title)}"`)
  await dialog.getByRole("button", { name: "Delete thread", exact: true }).click()
  await expect(dialog).toBeHidden()
})

Then("the thread {string} is open", async ({ app, names }, title: string) => {
  await expect(app.page.getByRole("heading", { level: 1 })).toHaveText([names.of(title)])
})

Then("the sidebar lists the thread {string}", async ({ app, names }, title: string) => {
  await expect(sidebar(app.page).getByRole("link", { name: names.of(title) })).toHaveCount(1)
})

Then("the sidebar does not list the thread {string}", async ({ app, names }, title: string) => {
  await expect(sidebar(app.page).getByRole("link", { name: names.of(title) })).toBeHidden()
})

Then("the sidebar lists the threads {string} in that order", async ({ app, names }, titles: string) => {
  const expected = titles.split(",").map((title) => names.of(title.trim()))
  await expect
    .poll(async () => {
      const links = await sidebar(app.page).getByRole("link").allTextContents()
      return links.map((text) => expected.find((title) => text.includes(title))).filter(Boolean)
    })
    .toStrictEqual(expected)
})

When("I pin the thread {string} from its menu", async ({ app, names }, title: string) => {
  await threadMenu(app.page, names.of(title), "Pin")
})

When("I unpin the thread {string} from its menu", async ({ app, names }, title: string) => {
  await threadMenu(app.page, names.of(title), "Unpin")
})

When("I copy the ID of the thread {string} from its menu", async ({ app, names }, title: string) => {
  await threadMenu(app.page, names.of(title), "Copy thread ID")
})

Then("the clipboard holds the ID of the thread {string}", async ({ app, threadIds }, title: string) => {
  await expect.poll(() => app.clipboardText()).toBe(threadIds.get(title))
})

const ownTitles = async (region: Locator, names: Names) =>
  (await region.getByRole("link").locator("[dir=auto]").allTextContents()).filter((text) => text.includes(names.of("")))

const pinned = (page: Page) => sidebar(page).getByRole("region", { name: "Pinned", exact: true })

Then("the pinned threads are {string}", async ({ app, names }, titles: string) => {
  const expected = titles.split(",").map((title) => names.of(title.trim()))
  await expect.poll(() => ownTitles(pinned(app.page), names)).toStrictEqual(expected)
})

Then("no thread is pinned", async ({ app, names }) => {
  await expect.poll(() => ownTitles(pinned(app.page), names)).toStrictEqual([])
})

const snoozed = (page: Page) => sidebar(page).getByRole("region", { name: "Snoozed", exact: true })

Then("the snoozed threads are {string}", async ({ app, names }, titles: string) => {
  const expected = titles.split(",").map((title) => names.of(title.trim()))
  await expect.poll(() => ownTitles(snoozed(app.page), names)).toStrictEqual(expected)
})

Then("no thread is snoozed", async ({ app, names }) => {
  await expect.poll(() => ownTitles(snoozed(app.page), names)).toStrictEqual([])
})

const openTab = (page: Page) => sidebar(page).getByRole("tabpanel")

Then("the open tab lists the threads {string} in that order", async ({ app, names }, titles: string) => {
  const expected = titles.split(",").map((title) => names.of(title.trim()))
  await expect
    .poll(async () => {
      const links = await openTab(app.page).getByRole("link").allTextContents()
      return links.map((text) => expected.find((title) => text.includes(title))).filter(Boolean)
    })
    .toStrictEqual(expected)
})

Then("the open tab lists the thread {string}", async ({ app, names }, title: string) => {
  await expect(openTab(app.page).getByRole("link", { name: names.of(title) })).toBeVisible()
})

const openTabMenu = async (page: Page, title: string, item: string) => {
  await clickRowButton(openTab(page), `Actions for ${title}`)
  await page.getByRole("menuitem", { name: item, exact: true }).click()
}

When(
  "I snooze the thread {string} until {string} from its menu",
  async ({ app, names }, title: string, time: string) => {
    await openTabMenu(app.page, names.of(title), "Snooze…")
    await app.page.getByRole("combobox", { name: "Snooze until" }).fill(time)
    await app.page.keyboard.press("Enter")
  },
)

When("I unsnooze the thread {string} from its menu", async ({ app, names }, title: string) => {
  await openTabMenu(app.page, names.of(title), "Unsnooze")
})

Then("the open tab does not list the thread {string}", async ({ app, names }, title: string) => {
  await expect(openTab(app.page).getByRole("link", { name: names.of(title) })).toBeHidden()
})

const openThreadProjectId = async (page: Page) => (await openThread(page))?.projectId

Then("the open thread belongs to the first project", async ({ app }) => {
  const [first] = await rpc(app.page, "projects.list", undefined)
  expect(await openThreadProjectId(app.page)).toBe(first?.id)
})

Then("the thread {string} is stored as {string}", async ({ app, names }, title: string, status: string) => {
  await expect
    .poll(async () => {
      const threads = await rpc(app.page, "threads.list", undefined)
      return threads.find((thread) => thread.title === names.of(title))?.status
    })
    .toBe(status)
})

Then("the thread {string} no longer exists", async ({ app, names }, title: string) => {
  await expect(sidebar(app.page).getByRole("link", { name: names.of(title) })).toBeHidden()
  const threads = await rpc(app.page, "threads.list", undefined)
  expect(threads.some((thread) => thread.title === names.of(title))).toBe(false)
})
