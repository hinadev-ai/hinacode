import { useState } from "react"
import { expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import "../../index.css"
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog.tsx"
import { ProjectIconPicker } from "./ProjectIconPicker.tsx"

const onChange = vi.fn()

function Picker({ initial }: { initial: string | null }) {
  const [icon, setIcon] = useState(initial)
  return (
    <Dialog open>
      <DialogContent>
        <DialogTitle>Project</DialogTitle>
        <ProjectIconPicker
          icon={icon}
          onChange={(next) => {
            onChange(next)
            setIcon(next)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

const trigger = (name: string) => page.getByRole("button", { name: `Change icon: ${name}`, exact: true })
const choice = (name: string) =>
  page.getByRole("group", { name: "Project icon" }).getByRole("button", { name, exact: true })

test("picks an icon with only the keyboard and returns focus", async () => {
  onChange.mockClear()
  await render(<Picker initial={null} />)
  trigger("Default").element().focus()
  await userEvent.keyboard("{Enter}")
  await expect.element(choice("Default")).toHaveFocus()
  await expect.element(choice("Default")).toHaveAttribute("aria-pressed", "true")

  await userEvent.keyboard("{ArrowLeft}{ArrowUp}")
  await expect.element(choice("Default")).toHaveFocus()
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(choice("Code")).toHaveFocus()
  await userEvent.keyboard("{ArrowDown}")
  await expect.element(choice("Tablet")).toHaveFocus()
  await userEvent.keyboard("{End}")
  await expect.element(choice("Tools")).toHaveFocus()
  await userEvent.keyboard("{ArrowUp}{Enter}")

  await expect.element(trigger("Shopping")).toHaveFocus()
  expect(onChange.mock.calls).toEqual([["cart"]])
})

test("Escape closes only the grid and changes nothing", async () => {
  onChange.mockClear()
  await render(<Picker initial="coin" />)
  await trigger("Money").click()
  await expect.element(choice("Money")).toHaveFocus()
  await userEvent.keyboard("{ArrowRight}{Escape}")
  await expect.element(page.getByRole("group", { name: "Project icon" })).not.toBeInTheDocument()
  await expect.element(trigger("Money")).toHaveFocus()
  await expect.element(page.getByRole("dialog", { name: "Project" })).toBeVisible()
  expect(onChange).not.toHaveBeenCalled()
})

test("an icon this version does not know shows the default, and the default clears a choice", async () => {
  onChange.mockClear()
  await render(<Picker initial="hologram" />)
  await trigger("Default").click()
  await choice("Default").click()
  await trigger("Default").click()
  await choice("Money").click()
  await trigger("Money").click()
  await choice("Default").click()
  await expect.element(trigger("Default")).toBeVisible()
  expect(onChange.mock.calls).toEqual([[null], ["coin"], [null]])
})
