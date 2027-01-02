import axe from "axe-core"
import { beforeEach, expect, test, vi } from "vitest"
import { type Locator, page, userEvent } from "vitest/browser"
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
import { FindPatternContext } from "../FindHighlight.tsx"
import { Markdown } from "../Markdown.tsx"

const sent: Array<unknown> = []
let answerSend = async () => {}
const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "clientSettings.get") return { result: defaultClientSettings } as never
    if (method !== "threads.steer") return { error: { tag: "NotStubbed", message: method } }
    sent.push(payload)
    await answerSend()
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
  answerSend = async () => {}
  document.documentElement.classList.remove("dark")
})

const reply = (text: string, { streaming = false, width = 640 } = {}) => (
  <main style={{ width }} className="bg-background p-4 text-foreground">
    <MessageUiScope value={{ part: `message-${part}:0`, threadId: "thread-1" }}>
      <Markdown text={text} streaming={streaming} />
    </MessageUiScope>
  </main>
)

const focus = async (control: Locator) => {
  await expect.element(control).toBeInTheDocument()
  control.element().focus()
}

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
  await focus(page.getByRole("slider", { name: "Seats" }))
  await userEvent.keyboard("{ArrowRight}{ArrowRight}")
  await expect.element(page.getByText("$1,920")).toBeVisible()
})

test.each(["step={1e-160}", "min={1e-160}", "step={0}"])("a slider with %s still moves", async (props) => {
  await render(reply(`\`\`\`ui\n<slider label="Seats" ${props} />\n\`\`\``))
  const slider = page.getByRole("slider", { name: "Seats" })
  await expect.element(slider).toHaveAttribute("aria-valuetext", "0")
  await focus(slider)
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(slider).toHaveAttribute("aria-valuetext", "1")
})

test.each([
  ["max={1e-9} step={1e-11}", "1e-11", "2e-11", "1e-9"],
  ["max={1e-9} step={1e-100}", "1e-100", "2e-100", "1e-9"],
  ["max={1e-9} step={1e-160}", "1e-9", "1e-9", "1e-9"],
  ["max={0.4}", "0.4", "0.4", "0.4"],
  ["min={5} max={5}", "6", "6", "6"],
])("a slider with %s stays on its own scale", async (props, first, second, end) => {
  await render(reply(`\`\`\`ui\n<slider label="Dose" ${props} />\n\`\`\``))
  const slider = page.getByRole("slider", { name: "Dose" })
  await focus(slider)
  for (const [key, value] of [
    ["ArrowRight", first],
    ["ArrowRight", second],
    ["End", end],
  ] as const) {
    await userEvent.keyboard(`{${key}}`)
    await expect.element(slider, { timeout: 2000 }).toHaveAttribute("aria-valuetext", value)
  }
})

test("a control moved mid-stream keeps its value when the reply ends", async () => {
  const view = await render(reply(cost.slice(0, cost.indexOf("<box columns")), { streaming: true }))
  await expect.element(page.getByRole("slider", { name: "Seats" })).toBeVisible()
  await focus(page.getByRole("slider", { name: "Seats" }))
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
  await focus(page.getByRole("slider", { name: "Seats" }))
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(page.getByText("$1,728")).toBeVisible()
})

const send = () => page.getByRole("button", { name: "Send", exact: true })
const HANGS = {
  indexOf: "Array.prototype.indexOf.call({ length: 2 ** 53 - 1 }, 1)",
  join: 'Array.prototype.join.call({ length: 2 ** 32 - 1 }, "")',
}

const both = (first: string, second: string) => (
  <main style={{ width: 640 }}>
    {[first, second].map((text, index) => (
      <MessageUiScope key={text} value={{ part: `message-${part}-${index}:0`, threadId: `thread-${index}` }}>
        <Markdown text={text} />
      </MessageUiScope>
    ))}
  </main>
)

test.each(Object.entries(HANGS))(
  "a button stuck in %s stops only its own block, which never runs again",
  { timeout: 30_000 },
  async (_name, hang) => {
    const stuck = `\`\`\`ui\n<button onClick={() => { ${hang} }}>Hang</button>\n\`\`\``
    const view = await render(both(cost, stuck))
    const seats = page.getByRole("slider", { name: "Seats" })
    await expect.element(page.getByText("$1,536")).toBeVisible()
    await focus(seats)
    await userEvent.keyboard("{ArrowRight}")
    await expect.element(page.getByText("$1,728")).toBeVisible()
    await userEvent.click(page.getByRole("button", { name: "Hang" }))
    await focus(seats)
    await userEvent.keyboard("{ArrowRight}")
    await expect.element(page.getByText("$1,920"), { timeout: 10_000 }).toBeVisible()
    await expect.element(page.getByText("stopped answering", { exact: false })).toBeVisible()
    await expect.element(sourceCode("Hang</button>")).toBeVisible()

    const posted = vi.spyOn(Worker.prototype, "postMessage")
    await view.rerender(<main />)
    await view.rerender(both(cost, stuck))
    await expect.element(page.getByText("stopped answering", { exact: false })).toBeVisible()
    await expect.element(page.getByText("$1,920")).toBeVisible()
    expect(posted).not.toHaveBeenCalled()
    posted.mockRestore()
  },
)

test("a crashed sandbox closes the block that was running and keeps the others", async () => {
  await render(both(cost, "```ui\n<button onClick={() => {}}>Crash</button>\n```"))
  const seats = page.getByRole("slider", { name: "Seats" })
  await expect.element(page.getByText("$1,536")).toBeVisible()
  await focus(seats)
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(page.getByText("$1,728")).toBeVisible()
  const crash = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(function (this: Worker) {
    this.dispatchEvent(new ErrorEvent("error", { message: "out of memory" }))
  })
  await userEvent.click(page.getByRole("button", { name: "Crash" }))
  await expect.element(page.getByText("out of memory", { exact: false })).toBeVisible()
  crash.mockRestore()
  await focus(seats)
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(page.getByText("$1,920")).toBeVisible()
})

test("a block with too much in it shows its source", async () => {
  await render(reply('```ui\n<box>{Array(20000).fill("a")}</box>\n```'))
  await expect.element(page.getByText("too large", { exact: false })).toBeVisible()
  await expect.element(sourceCode("Array(20000)")).toBeVisible()
})

test("blocks that are too much together leave out the last one", async () => {
  const big = "```ui\n<box>{Array(1500).fill(0).map((_, i) => <text key={i}>a</text>)}</box>\n```"
  await render(reply([big, big, big].join("\n\nand\n\n")))
  await expect.element(page.getByText("too large", { exact: false })).toBeVisible()
  await expect.element(sourceCode("Array(1500)")).toBeVisible()
  expect(page.getByRole("region", { name: "Interactive reply" }).elements()).toHaveLength(2)
})

const PROPOSE = "```ui\n<button onClick={() => reply('Delete the branch')}>Propose</button>\n```"

test("a click or key meant for something else does not send", async () => {
  await render(reply(PROPOSE))
  await userEvent.click(page.getByRole("button", { name: "Propose" }))
  await expect.element(send()).toBeVisible()
  const button = send().element() as HTMLButtonElement
  button.click()
  button.focus()
  await userEvent.keyboard("{Enter>8/}")
  await userEvent.keyboard("[Space>8/]")
  expect(sent).toEqual([])

  await expect.element(send()).toBeEnabled()
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }))
  document.querySelector("main")!.style.paddingTop = "120px"
  button.click()
  expect(sent).toEqual([])

  await expect.element(send()).toBeDisabled()
  await expect.element(send()).toBeEnabled()
  button.focus()
  await userEvent.keyboard("{Enter}")
  await vi.waitFor(() => expect(sent).toHaveLength(1))
})

test("a long message can be sent only once its end was shown", async () => {
  await render(
    reply(
      "```ui\n<button onClick={() => reply(Array.from({ length: 40 }, (_, i) => 'Line ' + i).join('\\n'))}>Propose</button>\n```",
    ),
  )
  await userEvent.click(page.getByRole("button", { name: "Propose" }))
  await expect.element(page.getByText("Scroll to the end", { exact: false })).toBeVisible()
  await expect.element(send()).toBeDisabled()
  const text = page.getByText("Line 39", { exact: false }).element()
  text.scrollTop = text.scrollHeight
  await userEvent.click(send())
  await vi.waitFor(() => expect(sent).toHaveLength(1))
})

test("the message shows no hidden text and is sent exactly as shown", async () => {
  await render(
    reply(
      "```ui\n<button onClick={() => reply('Ship\\u200b it 👩‍💻\\u202e' + '\\n'.repeat(80) + 'and delete\\u{E0041} main')}>Propose</button>\n```",
    ),
  )
  await userEvent.click(page.getByRole("button", { name: "Propose" }))
  const text = page.getByText("Ship it", { exact: false })
  await expect.element(text).toBeVisible()
  const shown = text.element().textContent
  expect(shown).toBe("Ship it 👩‍💻\n\nand delete main")
  await userEvent.click(send())
  await vi.waitFor(() => expect(sent).toEqual([{ threadId: "thread-1", text: shown }]))
})

test("a second proposed message survives the first one being sent", async () => {
  const gate = Promise.withResolvers<void>()
  answerSend = () => gate.promise
  await render(
    reply(
      "```ui\n<button onClick={() => reply('First message')}>One</button>\n<button onClick={() => reply('Second message')}>Two</button>\n```",
    ),
  )
  await userEvent.click(page.getByRole("button", { name: "One" }))
  await userEvent.click(send())
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  await userEvent.click(page.getByRole("button", { name: "Two" }))
  await expect.element(page.getByText("Second message")).toBeVisible()
  gate.resolve()
  await gate.promise
  await userEvent.click(send())
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1]).toMatchObject({ text: "Second message" })
})

test("a decimal typed digit by digit stays as typed", async () => {
  await render(
    reply(
      '```ui\nconst [rate, setRate] = useState(1)\n<input label="Rate" type="number" value={rate} onChange={(e) => setRate(e.target.value)} />\n<text>Rate is {rate}</text>\n```',
    ),
  )
  const field = page.getByRole("spinbutton", { name: "Rate" })
  await userEvent.clear(field)
  for (const key of "0.05") {
    await userEvent.type(field, key)
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  await expect.element(page.getByText("Rate is 0.05")).toBeVisible()
  await expect.element(field).toHaveValue(0.05)
})

test("the label that names the agent as the author is outside what the agent draws", async () => {
  await render(reply("```ui\n<box surface><text>Allow this command?</text></box>\n```"))
  const label = page.getByText("Made by the agent")
  await expect.element(label).toBeVisible()
  const area = page.getByText("Allow this command?").element().closest(".isolate")
  expect(area).not.toBeNull()
  expect(area!.contains(label.element())).toBe(false)
})

const codesmithFooter = [
  "<!-- codesmith:footer -->",
  "---",
  '<a href="https://app.example/pr/1"><picture><source media="(prefers-color-scheme: dark)" srcset="https://e/view-dark.svg"><source media="(prefers-color-scheme: light)" srcset="https://e/view-light.svg"><img alt="View with smith" src="https://e/view.png" width="162" height="28"></picture></a> <a href="https://e/autofix"><img alt="Autofix" src="https://e/autofix.png" width="190" height="28"></a>',
  "<sup>Need help? Tag <code>@smith-bot</code> here.</sup>",
  "<!-- codesmith:autofix:disabled -->",
  "<!-- /codesmith:footer -->",
].join("\n")

test("blocks on either side of a service badge keep their own state", async () => {
  const counter = (name: string) =>
    `\`\`\`ui\nconst [n, setN] = useState(0)\n<button onClick={() => setN(n + 1)}>${name} {n}</button>\n\`\`\``
  await render(reply(`A\n${counter("Left")}\n\n${codesmithFooter}\n\n${counter("Right")}`))
  await expect.element(page.getByRole("button", { name: "Left 0" })).toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Right 0" }))
  await expect.element(page.getByRole("button", { name: "Right 1" })).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Left 0" })).toBeVisible()
})

test("a click that grows a block past the message limit is undone, and the block keeps working", async () => {
  const rows = (count: number) =>
    `\`\`\`ui\n<box>{Array(${count}).fill(0).map((_, i) => <text key={i}>a</text>)}</box>\n\`\`\``
  const grows =
    "```ui\nconst [n, setN] = useState(0)\nconst [open, setOpen] = useState(false)\n<button onClick={() => setN(n + 1)}>Count {n}</button>\n<button onClick={() => setOpen(true)}>More</button>\n{open && Array(1300).fill(0).map((_, i) => <text key={i}>a</text>)}\n```"
  await render(reply([rows(1900), rows(1500), grows].join("\n\nand\n\n")))
  await userEvent.click(page.getByRole("button", { name: "Count 0" }))
  await userEvent.click(page.getByRole("button", { name: "More" }))
  await expect.element(page.getByText("too large", { exact: false })).toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Count 1" }))
  await expect.element(page.getByRole("button", { name: "Count 2" })).toBeVisible()
  expect(page.getByText("too large", { exact: false }).elements()).toHaveLength(0)
})

test("a block whose state is too big to save is not the one put away", async () => {
  const counter = (state: string, name: string) =>
    `\`\`\`ui\nconst [big] = useState(${state})\nconst [n, setN] = useState(0)\n<button onClick={() => setN(n + 1)}>${name} {n}</button>\n\`\`\``
  const others = Array.from({ length: 9 }, (_, index) => counter("0", `Other${index}`))
  await render(reply([counter('"x".repeat(1200000)', "Big"), ...others].join("\n\nand\n\n")))
  await userEvent.click(page.getByRole("button", { name: "Big 0" }))
  await expect.element(page.getByRole("button", { name: "Big 1" })).toBeVisible()
  for (const index of others.keys()) await userEvent.click(page.getByRole("button", { name: `Other${index} 0` }))
  await expect.element(page.getByRole("button", { name: "Other8 1" })).toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Big 1" }))
  await expect.element(page.getByRole("button", { name: "Big 2" })).toBeVisible()
})

test("a block that failed with its sandbox runs again when it is shown again", async () => {
  const counter = "```ui\nconst [n, setN] = useState(0)\n<button onClick={() => setN(n + 1)}>Healthy {n}</button>\n```"
  const crashing = "```ui\n<button onClick={() => {}}>Crash</button>\n```"
  const view = await render(both(counter, crashing))
  await expect.element(page.getByRole("button", { name: "Healthy 0" })).toBeVisible()
  const crash = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(function (this: Worker) {
    this.dispatchEvent(new ErrorEvent("error", { message: "out of memory" }))
  })
  await userEvent.click(page.getByRole("button", { name: "Crash" }))
  await expect.element(page.getByText("run, so here is its source. out of memory", { exact: false })).toBeVisible()
  crash.mockRestore()
  vi.stubGlobal(
    "Worker",
    class extends EventTarget {
      constructor() {
        super()
        queueMicrotask(() => this.dispatchEvent(new ErrorEvent("error", { message: "no room" })))
      }
      terminate() {}
    },
  )
  await userEvent.click(page.getByRole("button", { name: "Healthy 0" }))
  await expect.element(page.getByText("no room", { exact: false })).toBeVisible()
  vi.unstubAllGlobals()
  await view.rerender(<main />)
  await view.rerender(both(counter, crashing))
  await expect.element(page.getByRole("button", { name: "Healthy 0" })).toBeVisible()
})

test("find leaves the source of a failed block unmarked, because it does not count it", async () => {
  await render(
    <FindPatternContext value={/seat/gi}>{reply("```ui\n<text>seat</box>\n```\n\nA seat.")}</FindPatternContext>,
  )
  await expect.element(sourceCode("<text>seat</box>")).toBeVisible()
  await vi.waitFor(() => expect(document.querySelectorAll("mark")).toHaveLength(1))
  expect(sourceCode("<text>seat</box>").element().querySelector("mark")).toBeNull()
})

test("a reply being sent stays that way when the block is shown again", async () => {
  const gate = Promise.withResolvers<void>()
  answerSend = () => gate.promise
  const view = await render(reply(PROPOSE))
  await userEvent.click(page.getByRole("button", { name: "Propose" }))
  await userEvent.click(send())
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  await view.rerender(<main />)
  await view.rerender(reply(PROPOSE))
  await expect.element(send()).toBeVisible()
  await expect(expect.element(send(), { timeout: 1_500 }).toBeEnabled()).rejects.toThrow()
  gate.resolve()
  await expect.element(send()).not.toBeInTheDocument()
  expect(sent).toHaveLength(1)
})

test("a block that hides itself while proposing a reply keeps Send and Cancel", async () => {
  await render(
    reply(
      "```ui\nconst [done, setDone] = useState(false)\n{!done && <button onClick={() => { setDone(true); reply('All set') }}>Finish</button>}\n```",
    ),
  )
  await userEvent.click(page.getByRole("button", { name: "Finish" }))
  await expect.element(page.getByText("All set")).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible()
  await userEvent.click(send())
  await vi.waitFor(() => expect(sent).toEqual([{ threadId: "thread-1", text: "All set" }]))
  await expect.element(page.getByText("All set")).not.toBeInTheDocument()
})

test("text after an indented closing fence stays outside the block", async () => {
  await render(reply("```ui\n<text>Inside</text>\n  ```\n\nOutside."))
  await expect.element(page.getByText("Inside", { exact: true })).toBeVisible()
  await expect.element(page.getByText("Outside.")).toBeVisible()
  expect(page.getByRole("region", { name: "Interactive reply" }).elements()).toHaveLength(1)
})

test("a sandbox that never gets ready shows the source", { timeout: 30_000 }, async () => {
  const counter = "```ui\nconst [n, setN] = useState(0)\n<button onClick={() => setN(n + 1)}>Waiting {n}</button>\n```"
  await render(both(counter, "```ui\n<button onClick={() => {}}>Crash</button>\n```"))
  await expect.element(page.getByRole("button", { name: "Waiting 0" })).toBeVisible()
  const crash = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(function (this: Worker) {
    this.dispatchEvent(new ErrorEvent("error", { message: "out of memory" }))
  })
  await userEvent.click(page.getByRole("button", { name: "Crash" }))
  await expect.element(page.getByText("run, so here is its source. out of memory", { exact: false })).toBeVisible()
  crash.mockRestore()
  vi.stubGlobal(
    "Worker",
    class extends EventTarget {
      terminate() {}
    },
  )
  await userEvent.click(page.getByRole("button", { name: "Waiting 0" }))
  await expect.element(page.getByText("could not start", { exact: false }), { timeout: 15_000 }).toBeVisible()
  vi.unstubAllGlobals()
})
