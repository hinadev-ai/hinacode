import { expect, type Locator, type Page } from "@playwright/test"
import type { HinacodeApp } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { rpc } from "../support/rpc.ts"
import { Seed, SEEDED_AT } from "../support/seed.ts"

type Side = "beside" | "on the page"

const beside = (page: Page) => page.locator('[data-workspace-pane="split"]')
const onPage = (page: Page) => page.locator('main [data-workspace-pane="content"] > div').first()
const side = (page: Page, where: Side) => (where === "beside" ? beside(page) : onPage(page))
const transcript = (pane: Locator) => pane.locator(".scroll-fade")
const composer = (pane: Locator) => pane.getByRole("combobox", { name: "Message", exact: true })
const title = (pane: Locator, name: string) => pane.getByRole("heading", { level: 1, name, exact: true })
const sidebarLink = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Projects, folders and threads" })
    .getByRole("link", { name: new RegExp(name) })
    .first()

const topOf = (scroller: Locator) => scroller.evaluate((element) => Math.round(element.scrollTop))
const belowView = (scroller: Locator) =>
  scroller.evaluate((element) => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop))

const settledTop = async (scroller: Locator) => {
  let last = -1
  await expect
    .poll(async () => {
      const top = await topOf(scroller)
      const same = top === last
      last = top
      return same
    })
    .toBe(true)
  return last
}

const starts = new WeakMap<HinacodeApp, Record<Side, number>>()
const windows = new WeakMap<HinacodeApp, Page>()
const startOf = (app: HinacodeApp, where: Side) => starts.get(app)![where]

const remember = async (app: HinacodeApp) => {
  await expect.poll(() => belowView(transcript(beside(app.page)))).toBeLessThan(5)
  starts.set(app, {
    beside: await settledTop(transcript(beside(app.page))),
    "on the page": await settledTop(transcript(onPage(app.page))),
  })
}

const wheelUpOver = async (page: Page, target: Locator) => {
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -300)
}

Given(
  "a split with the thread {string} on the page and {string} beside it",
  async ({ approvalApp: app, repo }, first: string, second: string) => {
    const seed = new Seed(app.dbPath)
    const projectId = seed.project({ name: "ledger", rootPath: repo })
    const names = [first, second, "Audit exports"]
    const ids = names.map((name) => seed.thread({ projectId, title: name }))
    const links = ids.map((id) => `@thread:${id}`).join("\n\n")
    ids.forEach((threadId, thread) => {
      const text = `${"A line of the reply.\n\n".repeat(80)}${links}`
      const messages = [
        { role: "user", text: "Please look into this" },
        { role: "assistant", text },
      ] as const
      messages.forEach((message, index) =>
        seed.message({
          id: `split-${thread}-${index}`,
          threadId,
          role: message.role,
          parts: [{ type: "text", text: message.text }],
          createdAt: SEEDED_AT.replace("00.000", `0${index}.000`),
          completedAt: SEEDED_AT,
          usage: null,
          forkPoint: null,
        }),
      )
    })
    await app.reload()
    await app.page.setViewportSize({ width: 1600, height: 900 })
    await sidebarLink(app.page, first).click()
    await sidebarLink(app.page, second).click({ button: "middle" })
    await app.page.getByRole("tab", { name: second }).click({ button: "right" })
    await app.page.getByRole("menuitem", { name: "Open to the side", exact: true }).click()
    await expect(title(beside(app.page), second)).toBeVisible()
    await expect(transcript(beside(app.page))).toBeVisible()
    await remember(app)
  },
)

When("the thread beside asks for an approval", async ({ approvalApp: app }) => {
  await composer(beside(app.page)).fill("Install the dependencies")
  await beside(app.page).getByRole("button", { name: "Send", exact: true }).click()
  await expect(beside(app.page).getByRole("button", { name: "Allow", exact: true })).toBeVisible()
  await remember(app)
})

When("I turn the wheel up over the approval beside", async ({ approvalApp: app }) => {
  await wheelUpOver(app.page, beside(app.page).getByRole("button", { name: "Allow", exact: true }))
})

When("I write a draft beside that is too long for its box", async ({ approvalApp: app }) => {
  await composer(beside(app.page)).fill(Array.from({ length: 60 }, (_, line) => `Line ${line}`).join("\n"))
  await remember(app)
})

const draftScroller = (app: HinacodeApp) =>
  composer(beside(app.page)).evaluateHandle((element) => {
    let scroller: HTMLElement | null = element as HTMLElement
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight + 1) scroller = scroller.parentElement
    return scroller!
  })

When("I turn the wheel up over the draft beside", async ({ approvalApp: app }) => {
  const scroller = await draftScroller(app)
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await wheelUpOver(app.page, beside(app.page).locator("[data-composer-form]"))
})

When("I drag the scrollbar beside up from its bottom end", async ({ approvalApp: app }) => {
  const box = (await transcript(beside(app.page)).boundingBox())!
  const x = box.x + box.width - 7
  const y = box.y + box.height - 20
  await app.page.mouse.move(x, y)
  await app.page.mouse.down()
  await app.page.mouse.move(x, y - 200, { steps: 8 })
  await app.page.mouse.up()
})

When(/^I click the link to "([^"]*)" (beside|on the page)$/, async ({ approvalApp: app }, name: string, at: string) => {
  await side(app.page, at as Side)
    .getByRole("link", { name: `@${name}` })
    .click()
})

When("I move the page's thread to its own window", async ({ approvalApp: app }) => {
  const opened = app.page.context().waitForEvent("page")
  await onPage(app.page).getByRole("button", { name: "Open in new window", exact: true }).click()
  windows.set(app, await opened)
})

When("I open {string} from the sidebar", async ({ approvalApp: app }, name: string) => {
  await sidebarLink(app.page, name).click()
  await expect(title(app.page.getByRole("main"), name)).toBeVisible()
})

When("I expand the side panel", async ({ approvalApp: app }) => {
  await app.page.getByRole("button", { name: "Expand panel", exact: true }).click()
  await expect(composer(onPage(app.page))).toBeHidden()
})

When("the window is too narrow to keep the side panel beside the page", async ({ approvalApp: app }) => {
  await app.page.setViewportSize({ width: 1000, height: 900 })
})

When("I open the side panel over the page", async ({ approvalApp: app }) => {
  await app.page.getByRole("button", { name: "Show thread details", exact: true }).click()
  await expect(app.page.getByRole("dialog")).toBeVisible()
})

const palette = (page: Page) => page.getByRole("dialog").getByRole("combobox")

When("I open the command palette over the split", async ({ approvalApp: app }) => {
  await app.page.keyboard.press("ControlOrMeta+Shift+p")
  await expect(palette(app.page)).toBeFocused()
})

When("I close the command palette", async ({ approvalApp: app }) => {
  await app.page.keyboard.press("Escape")
  await expect(palette(app.page)).toHaveCount(0)
})

When("I type {string}", async ({ approvalApp: app }, text: string) => {
  await app.page.keyboard.type(text, { delay: 50 })
})

Then("the command palette contains {string}", async ({ approvalApp: app }, text: string) => {
  await expect(palette(app.page)).toHaveValue(`>${text}`)
})

When("{string} is revealed", async ({ approvalApp: app }, name: string) => {
  const threads = await rpc(app.page, "threads.list", undefined)
  await rpc(app.page, "threads.reveal", { threadId: threads.find((thread) => thread.title === name)!.id })
})

Then("the thread {string} is in view on the page", async ({ approvalApp: app }, name: string) => {
  await expect(app.page.getByRole("dialog")).toHaveCount(0)
  await expect(title(onPage(app.page), name)).toBeVisible()
  await expect(composer(onPage(app.page))).toBeVisible()
})

When("I click the link to {string} in that window", async ({ approvalApp: app }, name: string) => {
  await app.page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await windows
    .get(app)!
    .getByRole("link", { name: `@${name}` })
    .click()
})

Then("the transcript beside has scrolled up and stays there", async ({ approvalApp: app }) => {
  const scroller = transcript(beside(app.page))
  await expect.poll(() => topOf(scroller)).toBeLessThan(startOf(app, "beside") - 100)
  expect(await settledTop(scroller)).toBeLessThan(startOf(app, "beside") - 100)
})

Then(/^the transcript (beside|on the page) has not moved$/, async ({ approvalApp: app }, at: string) => {
  expect(await settledTop(transcript(side(app.page, at as Side)))).toBe(startOf(app, at as Side))
})

Then("the draft beside has scrolled up", async ({ approvalApp: app }) => {
  const scroller = await draftScroller(app)
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop))
    .toBeGreaterThan(50)
})

Then(
  "the split shows {string} on the page and {string} beside it",
  async ({ approvalApp: app }, first: string, second: string) => {
    await expect(title(beside(app.page), second)).toBeVisible()
    await expect(title(onPage(app.page), first)).toBeVisible()
  },
)

Then(/^the message box (beside|on the page) has the focus$/, async ({ approvalApp: app }, at: string) => {
  await expect(composer(side(app.page, at as Side))).toBeFocused()
})

Then("{string} opens in a window of its own", async ({ approvalApp: app }, name: string) => {
  const others = () =>
    app.page
      .context()
      .pages()
      .filter((page) => page !== app.page && page !== windows.get(app))
  await expect.poll(() => others().length).toBe(1)
  await expect(title(others()[0]!.getByRole("main"), name)).toBeVisible()
})

Then("the main window still has {string} on its page", async ({ approvalApp: app }, name: string) => {
  await expect(app.page.getByRole("tab", { name, selected: true })).toBeVisible()
})

Then("the main window shows and focuses {string}", async ({ approvalApp: app }, name: string) => {
  await expect(title(app.page.getByRole("main"), name)).toBeVisible()
  await expect(composer(app.page.getByRole("main"))).toBeFocused()
  expect(app.page.context().pages()).toHaveLength(2)
})
