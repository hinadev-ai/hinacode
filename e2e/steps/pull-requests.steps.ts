import { expect, type Page } from "@playwright/test"
import { Then, When } from "../support/fixtures.ts"

const pageHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Pull requests", exact: true })
const openInvolvement = async (page: Page) => {
  await page.getByRole("button", { name: "Filter pull requests", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Involvement/ }).click()
}
const viewsMenu = (page: Page) => page.getByRole("button", { name: "Views", exact: true })

When("I open the pull requests page from the sidebar", async ({ app }) => {
  await app.page.getByRole("link", { name: "Pull requests", exact: true }).click()
  await expect(pageHeading(app.page)).toBeVisible()
})

When("I open the pull requests page from the command palette", async ({ app }) => {
  await app.page.keyboard.press("ControlOrMeta+Shift+p")
  await app.page
    .getByRole("dialog")
    .getByRole("combobox", { name: "Search", exact: true })
    .pressSequentially("Open pull requests")
  await expect(app.page.getByRole("option").first()).toContainText("Open pull requests")
  await app.page.keyboard.press("Enter")
  await expect(pageHeading(app.page)).toBeVisible()
})

When("I filter pull requests to {string}", async ({ app }, name: string) => {
  await openInvolvement(app.page)
  await app.page.getByRole("menuitemradio", { name, exact: true }).click()
  await expect(app.page.getByRole("menu")).toHaveCount(0)
})

When("I save the current pull request view as {string}", async ({ app }, name: string) => {
  await viewsMenu(app.page).click()
  await app.page.getByRole("menuitem", { name: "Save current view", exact: true }).click()
  const dialog = app.page.getByRole("dialog")
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name)
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(dialog).toBeHidden()
})

When("I apply the saved pull request view {string}", async ({ app }, name: string) => {
  await viewsMenu(app.page).click()
  await app.page.getByRole("menuitemradio", { name, exact: true }).click()
})

Then("the pull requests page is open", async ({ app }) => {
  await expect(pageHeading(app.page)).toBeVisible()
})

Then("the pull request search field is focused", async ({ app }) => {
  await expect(app.page.getByRole("searchbox", { name: "Search pull requests", exact: true })).toBeFocused()
})

Then("the pull request involvement filter is {string}", async ({ app }, name: string) => {
  await openInvolvement(app.page)
  await expect(app.page.getByRole("menuitemradio", { name, exact: true })).toHaveAttribute("aria-checked", "true")
  await app.page.keyboard.press("Escape")
  await app.page.keyboard.press("Escape")
})
