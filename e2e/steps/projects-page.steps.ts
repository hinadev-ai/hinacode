import { expect, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { Names } from "../support/fixtures.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import type { Seed } from "../support/seed.ts"
import { clickRowButton, sidebar } from "../support/ui.ts"

const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Projects", exact: true })
const list = (page: Page) => page.getByRole("main").getByRole("list", { name: "Projects", exact: true })
const pinned = (page: Page) => sidebar(page).getByRole("region", { name: "Pinned", exact: true })

const searchMatch = (page: Page, name: string) => sidebar(page).getByRole("region", { name, exact: true })

const ownNames = async (page: Page, names: Names, region: "page" | "pinned") => {
  const texts = await (region === "page" ? list(page) : pinned(page))
    .locator("[data-slot=project-name]")
    .allTextContents()
  return texts.filter((text) => text.endsWith(names.of(""))).toSorted()
}

const namesIn = (text: string, names: Names) =>
  text === "" ? [] : text.split(",").map((name) => names.of(name.trim()))

const idOf = (ids: Map<string, string>, name: string) => {
  const id = ids.get(name)
  if (!id) throw new Error(`nothing seeded as ${name}`)
  return id
}

const seedCoordinator = (seed: Seed, userData: string, name: string, folderIds: ReadonlyArray<string>) => {
  const rootPath = join(userData, "bots", name)
  mkdirSync(rootPath, { recursive: true })
  return seed.project({ name, rootPath, kind: "bot", folderIds })
}

Given(
  "a coordinator {string} that works in {string}",
  async ({ app, seed, names, projectIds }, name: string, folder: string) => {
    projectIds.set(name, seedCoordinator(seed, app.userData, names.of(name), [idOf(projectIds, folder)]))
    await app.reload()
  },
)

Given("a coordinator {string} without folders", async ({ app, seed, names, projectIds }, name: string) => {
  projectIds.set(name, seedCoordinator(seed, app.userData, names.of(name), []))
  await app.reload()
})

Given(
  "the coordinator {string} started the thread {string} in {string}",
  async ({ app, seed, names, projectIds, threadIds }, name: string, title: string, folder: string) => {
    threadIds.set(
      title,
      seed.thread({
        projectId: idOf(projectIds, folder),
        title: names.of(title),
        ownerProjectId: idOf(projectIds, name),
      }),
    )
    await app.reload()
  },
)

When("the conversation of {string} was interrupted", async ({ app, seed, names, projectIds }, name: string) => {
  seed.thread({ projectId: idOf(projectIds, name), title: names.of(name), status: "interrupted" })
  await app.reload()
})

When("I open the projects page from the sidebar", async ({ app }) => {
  await sidebar(app.page)
    .getByRole("link", { name: /^Projects/ })
    .click()
  await expect(heading(app.page)).toBeVisible()
})

When("I search the projects for {string}", async ({ app, names }, text: string) => {
  await app.page.getByRole("button", { name: "Search projects", exact: true }).click()
  await app.page.getByRole("searchbox", { name: "Search projects", exact: true }).fill(text)
  await expect(list(app.page).getByText(names.of("Release"))).toHaveCount(0)
})

When("I open the coordinator {string} from the page", async ({ app, names }, name: string) => {
  await list(app.page).getByText(names.of(name), { exact: true }).click()
})

When(
  "I choose {string} for the coordinator {string} on the page",
  async ({ app, names }, item: string, name: string) => {
    await clickRowButton(list(app.page), `Actions for ${names.of(name)}`)
    await app.page.getByRole("menuitem", { name: item, exact: true }).click()
  },
)

When(
  "I choose {string} for the coordinator {string} in the sidebar",
  async ({ app, names }, item: string, name: string) => {
    await clickRowButton(pinned(app.page), `Actions for ${names.of(name)}`)
    await app.page.getByRole("menuitem", { name: item, exact: true }).click()
  },
)

When("I search the sidebar for {string}", async ({ app }, text: string) => {
  await sidebar(app.page).getByRole("searchbox").fill(text)
})

When(
  "I choose {string} for the coordinator {string} in the sidebar search",
  async ({ app, names }, item: string, name: string) => {
    await clickRowButton(searchMatch(app.page, names.of(name)), `Actions for ${names.of(name)}`)
    await app.page.getByRole("menuitem", { name: item, exact: true }).click()
  },
)

Then("the sidebar search finds the coordinator {string}", async ({ app, names }, name: string) => {
  await expect(
    searchMatch(app.page, names.of(name))
      .getByRole("button", { name: names.of(name) })
      .first(),
  ).toBeVisible()
  await expect(sidebar(app.page).getByText("No matching threads")).toHaveCount(0)
})

Then("the sidebar search has matches", async ({ app }) => {
  await expect(sidebar(app.page).getByText("No matching threads")).toHaveCount(0)
})

Then("the projects page lists {string}", async ({ app, names }, expected: string) => {
  await expect(heading(app.page)).toBeVisible()
  await expect.poll(() => ownNames(app.page, names, "page")).toStrictEqual(namesIn(expected, names))
})

Then("the pinned coordinators are {string}", async ({ app, names }, expected: string) => {
  await expect.poll(() => ownNames(app.page, names, "pinned")).toStrictEqual(namesIn(expected, names))
})

Then("the sidebar does not list the coordinator {string}", async ({ app, names }, name: string) => {
  await expect(sidebar(app.page).getByText(names.of(name), { exact: true })).toHaveCount(0)
})

Then("the conversation of {string} is open", async ({ app, names }, name: string) => {
  await expect(heading(app.page)).toHaveCount(0)
  await expect(app.page.getByRole("button", { name: "Project settings", exact: true })).toBeVisible()
  await expect(app.page.getByRole("main").getByText(names.of(name), { exact: true }).first()).toBeVisible()
})

Then("the Projects link has the focus", async ({ app }) => {
  await expect(sidebar(app.page).getByRole("link", { name: /^Projects/ })).toBeFocused()
})

Then("a project needs me", async ({ app }) => {
  await expect(sidebar(app.page).getByRole("link", { name: "Projects A project needs you" })).toBeVisible()
})

Then("no project needs me", async ({ app }) => {
  await expect(sidebar(app.page).getByRole("link", { name: "Projects", exact: true })).toBeVisible()
})

Then(
  "the sidebar lists the thread {string} under the coordinator {string}",
  async ({ app, names }, title: string, name: string) => {
    const section = sidebar(app.page).getByRole("region", { name: names.of(name), exact: true })
    await expect(section.getByRole("link", { name: new RegExp(names.of(title)) })).toBeVisible()
    await expect(sidebar(app.page).getByText("No matching threads")).toHaveCount(0)
  },
)
