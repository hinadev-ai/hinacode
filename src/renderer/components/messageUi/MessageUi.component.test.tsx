import axe from "axe-core"
import { beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import cost from "../../../../packages/message-ui/examples/cost.md?raw"
import form from "../../../../packages/message-ui/examples/form.md?raw"
import gallery from "../../../../packages/message-ui/examples/gallery.md?raw"
import table from "../../../../packages/message-ui/examples/table.md?raw"
import weather from "../../../../packages/message-ui/examples/weather.md?raw"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultClientSettings } from "../../../shared/domain.ts"
import { MessageUiScope } from "../../lib/messageUi.ts"
import "../../index.css"
import { Markdown } from "../Markdown.tsx"

const sent: Array<unknown> = []
const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "clientSettings.get") return { result: defaultClientSettings } as never
    if (method !== "threads.steer") return { error: { tag: "NotStubbed", message: method } }
    sent.push(payload)
    return { result: undefined } as never
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

let part = 0
beforeEach(() => {
  part++
  sent.length = 0
  document.documentElement.classList.remove("dark")
})

const reply = (text: string, { streaming = false, width = 640 } = {}) => (
  <main style={{ width }} className="bg-background p-4 text-foreground">
    <MessageUiScope value={{ part: `message-${part}:0`, threadId: "thread-1" }}>
      <Markdown text={text} streaming={streaming} />
    </MessageUiScope>
  </main>
)

const sourceCode = (text: string) => page.getByRole("figure").filter({ hasText: text })

const EXAMPLES = { weather, cost, table, form, gallery }

test.each(
  Object.entries(EXAMPLES).flatMap(([name, text]) => [
    { name, text, width: 640, dark: false },
    { name, text, width: 320, dark: true },
  ]),
)("$name fits $width px with dark $dark and passes axe", async ({ name, text, width, dark }) => {
  document.documentElement.classList.toggle("dark", dark)
  await render(reply(text, { width }))
  const ui = page.getByRole("region", { name: "Interactive reply" })
  await expect.element(ui).toBeVisible()
  if (name === "weather") await expect.element(ui.getByLabelText("Daily high").first()).toBeVisible()
  const element = ui.element()
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth)
  const { violations } = await axe.run(element)
  expect(violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])).toEqual([])
})

test("the cost follows the slider from the keyboard", async () => {
  await render(reply(cost))
  await expect.element(page.getByText("$1,536")).toBeVisible()
  page.getByRole("slider", { name: "Seats" }).element().focus()
  await userEvent.keyboard("{ArrowRight}{ArrowRight}")
  await expect.element(page.getByText("$1,920")).toBeVisible()
})

test("a control moved mid-stream keeps its value when the reply ends", async () => {
  const view = await render(reply(cost.slice(0, cost.indexOf("<box columns")), { streaming: true }))
  await expect.element(page.getByRole("slider", { name: "Seats" })).toBeVisible()
  page.getByRole("slider", { name: "Seats" }).element().focus()
  await userEvent.keyboard("{ArrowRight}")
  await view.rerender(reply(cost, { streaming: true }))
  await view.rerender(reply(cost))
  await expect.element(page.getByText("$1,728")).toBeVisible()
  await expect.element(page.getByRole("slider", { name: "Seats" })).toHaveAttribute("aria-valuetext", "9")
})

test("a field in a column is only as tall as its content", async () => {
  await render(reply(form))
  const field = page.getByRole("textbox", { name: "Release name" })
  await expect.element(field).toBeVisible()
  expect(field.element().parentElement?.offsetHeight).toBeLessThan(80)
})

test("a box label is visible and names its group", async () => {
  await render(reply('```ui\n<box surface label="Lisbon"><text>Mostly sunny</text></box>\n```'))
  await expect.element(page.getByText("Lisbon")).toBeVisible()
  await expect.element(page.getByRole("group", { name: "Lisbon" })).toBeVisible()
})

test("typing quickly keeps every character", async () => {
  await render(reply(table))
  const search = page.getByRole("searchbox", { name: "Find a service" })
  await userEvent.type(search, "billing")
  await expect.element(search).toHaveValue("billing")
  await expect.element(page.getByText("1 of 6 services")).toBeVisible()
})

test("the form sends nothing until the user confirms the exact message", async () => {
  await render(reply(form))
  await userEvent.type(page.getByRole("textbox", { name: "Release name" }), "2.4.0")
  await userEvent.click(page.getByRole("button", { name: "Next" }))
  await expect.element(page.getByText("Step 2 of 3")).toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Next" }))
  await userEvent.click(page.getByRole("button", { name: "Set up release" }))
  const text = "Set up release 2.4.0 for the beta channel. Email the changelog."
  await expect.element(page.getByText(text)).toBeVisible()
  expect(sent).toEqual([])
  await userEvent.click(page.getByRole("button", { name: "Send", exact: true }))
  await expect.element(page.getByText(text)).not.toBeInTheDocument()
  expect(sent).toEqual([{ threadId: "thread-1", text }])
})

test("a broken block explains itself and shows its source", async () => {
  await render(reply("Before\n\n```ui\n<box><text>Hi</box>\n```\n\nAfter"))
  await expect.element(page.getByText("This interface could not run", { exact: false })).toBeVisible()
  await expect.element(sourceCode("<box><text>Hi</box>")).toBeVisible()
  await expect.element(page.getByText("After")).toBeVisible()
})

test("a sandbox that cannot start shows the source instead of waiting forever", async () => {
  const send = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(function (this: Worker) {
    this.dispatchEvent(new Event("error"))
  })
  await render(reply(cost))
  await expect.element(page.getByText("The sandbox could not start.", { exact: false })).toBeVisible()
  await expect.element(sourceCode("const [seats, setSeats]")).toBeVisible()
  send.mockRestore()
})

test("a ui block outside a reply stays source code", async () => {
  await render(<Markdown text={cost} />)
  await expect.element(sourceCode("const [seats, setSeats]")).toBeVisible()
  expect(page.getByRole("slider").elements()).toHaveLength(0)
})

test("a number field keeps the type of its own value", async () => {
  await render(
    reply(
      '```ui\nconst [text, setText] = useState("1")\nconst [count, setCount] = useState(1)\n<input label="Text" type="number" value={text} onChange={(e) => setText(e.target.value)} />\n<input label="Count" type="number" value={count} onChange={(e) => setCount(e.target.value)} />\n<text>{typeof text} {typeof count}</text>\n```',
    ),
  )
  await userEvent.fill(page.getByRole("spinbutton", { name: "Text" }), "12")
  await userEvent.fill(page.getByRole("spinbutton", { name: "Count" }), "12")
  await expect.element(page.getByText("string number")).toBeVisible()
  await userEvent.clear(page.getByRole("spinbutton", { name: "Count" }))
  await userEvent.fill(page.getByRole("spinbutton", { name: "Count" }), "7")
  await expect.element(page.getByText("string number")).toBeVisible()
})

test("text after a reply that starts with a block stays text", async () => {
  await render(
    reply("```ui\n<text>{`Total ${2 + 3}`}</text>\n```\n\nThe **total** is five.\n\n```ui\n<text>Second</text>\n```"),
  )
  await expect.element(page.getByText("Total 5")).toBeVisible()
  await expect.element(page.getByText("Second")).toBeVisible()
  await expect.element(page.getByText("The total is five.")).toBeVisible()
  expect(page.getByRole("region", { name: "Interactive reply" }).elements()).toHaveLength(2)
})

test("a block that shows nothing falls back to its source, or closes after an action", async () => {
  await render(reply("```ui\nconst total = 5\n```"))
  await expect.element(sourceCode("const total = 5")).toBeVisible()
  part++
  await render(
    reply(
      "```ui\nconst [open, setOpen] = useState(true)\n{open && <button onClick={() => setOpen(false)}>Dismiss</button>}\n```",
    ),
  )
  await userEvent.click(page.getByRole("button", { name: "Dismiss" }))
  await expect.element(page.getByRole("button", { name: "Dismiss" })).not.toBeInTheDocument()
  expect(document.querySelector("[data-message-ui-pending]")).toBeNull()
})

test("a chart ignores fields it does not plot", async () => {
  await render(
    reply(
      '```ui\n<chart label="Price" x="name" series={["price"]} rows={[{ name: "Pro", price: 20, popular: true }]} />\n```',
    ),
  )
  await expect.element(page.getByRole("figure", { name: "Price" })).toBeVisible()
  expect(page.getByText("no usable data", { exact: false }).elements()).toHaveLength(0)
})

test("a slow block that streams does not hold up another block", async () => {
  await render(reply(cost))
  await expect.element(page.getByText("$1,536")).toBeVisible()
  part++
  const slow = `\`\`\`ui\nwhile (true) {}\n${"<text>more</text>\n".repeat(60)}`
  const view = await render(reply(slow.slice(0, 40), { streaming: true }))
  for (let length = 60; length < slow.length; length += 20)
    await view.rerender(reply(slow.slice(0, length), { streaming: true }))
  page.getByRole("slider", { name: "Seats" }).element().focus()
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(page.getByText("$1,728")).toBeVisible()
})
