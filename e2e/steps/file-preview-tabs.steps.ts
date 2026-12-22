import { expect, type Page } from "@playwright/test"
import { Then, When } from "../support/fixtures.ts"

const fileTabs = (page: Page) => page.getByRole("tablist", { name: "Open tabs", exact: true })
const fileTab = (page: Page, name: string) => fileTabs(page).getByRole("tab", { name, exact: true })

When("I double-click {string} in the file tree", async ({ app }, name: string) => {
  await app.page.getByRole("tree", { name: "Workspace files" }).getByRole("treeitem", { name, exact: true }).dblclick()
})

When("I select the file tab {string}", async ({ app }, name: string) => {
  await fileTab(app.page, name).click()
  await expect(fileTab(app.page, name)).toHaveAttribute("aria-selected", "true")
})

When("I close the file tab {string}", async ({ app }, name: string) => {
  await fileTab(app.page, name).click({ button: "middle" })
})

Then("the file tabs read {string}", async ({ app }, expected: string) => {
  await expect
    .poll(() =>
      fileTabs(app.page)
        .getByRole("tab")
        .evaluateAll((tabs) =>
          tabs
            .map((tab) => {
              const label = tab.querySelector("span")
              const italic = label !== null && getComputedStyle(label).fontStyle === "italic"
              return `${label?.textContent ?? ""}${italic ? " (preview)" : ""}`
            })
            .join(", "),
        ),
    )
    .toBe(expected)
})
