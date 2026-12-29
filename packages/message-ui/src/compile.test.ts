import { expect, test } from "vitest"
import { compile } from "./compile.ts"

const run = (source: string, complete = true) => {
  const compiled = compile(source, { complete })
  if (!compiled.ok) throw new Error(compiled.message)
  const roots: Array<unknown> = []
  const h = (type: unknown, props: object, ...children: Array<unknown>) => ({ type, props, children })
  // oxlint-disable-next-line typescript/no-implied-eval -- the test runs its own fixed samples
  new Function("__h", "__emit", "useState", compiled.code)(
    h,
    (root: unknown) => roots.push(root),
    (value: unknown) => [value, () => undefined],
  )
  return roots
}

const COUNTER = `const [n, setN] = useState(10)
<text>Raised \${n * 2} so far</text>
<button onClick={() => setN(n + 1)}>Sell one</button>
const tax = n / 2 / 1
<text>Tax {tax}</text>`

const NESTED = `const items = [{ id: 1, name: "a < b" }, { id: 2, name: "c" }]
const [open, setOpen] = useState(true)
<box gap="sm">
  {/* a list */}
  {items.map((item) => (
    <box key={item.id} direction="row">
      <text>{item.name}</text>
      {open && <text tone="muted">{\`#\${item.id}\`}</text>}
    </box>
  ))}
  {open ? <button onClick={() => { setOpen(false) }}>Hide</button> : <text>Hidden</text>}
</box>`

test("code and elements alternate without semicolons", () => {
  expect(run(COUNTER)).toMatchObject([
    { type: "text", children: ["Raised $", 20, " so far"] },
    { type: "button", children: ["Sell one"] },
    { type: "text", children: ["Tax ", 5] },
  ])
})

test("an expression in braces between elements shows its element", () => {
  const source =
    "const step = 1\n<text>a</text>\n{step === 1 && <text>b</text>}\n{[1, 2].map((n) => <text key={n}>{n}</text>)}"
  expect(run(source)).toMatchObject([{ children: ["a"] }, { children: ["b"] }, [{ children: [1] }, { children: [2] }]])
})

test("a comparison is not mistaken for an element", () => {
  expect(run("const a = 1, b = 2\nconst less = a <b\n<text>{String(less)}</text>")).toMatchObject([
    { type: "text", children: ["true"] },
  ])
})

test.each([
  ["counter", COUNTER],
  ["nested", NESTED],
])("every prefix of the %s sample either waits or runs", (_name, source) => {
  let shown = 0
  for (let length = 1; length <= source.length; length++) {
    const prefix = source.slice(0, length)
    if (!compile(prefix, { complete: false }).ok) continue
    const roots = run(prefix, false)
    expect(roots.length, prefix).toBeGreaterThanOrEqual(shown)
    shown = roots.length
  }
  expect(JSON.stringify(run(source, false))).toBe(JSON.stringify(run(source)))
})

test("an open tag renders before its children are written", () => {
  expect(run('<box gap="sm"><text>Hel', false)).toMatchObject([
    { type: "box", props: { gap: "sm" }, children: [{ type: "text", children: ["Hel"] }] },
  ])
})

test("a button works while the elements after it are still arriving", () => {
  const partial = COUNTER.slice(0, COUNTER.indexOf("const tax") + 8)
  expect(run(partial, false)).toMatchObject([{ type: "text" }, { type: "button" }])
})

test("a finished block with a syntax error reports where it is", () => {
  expect(compile("<box><text>Hi</box>", { complete: true })).toMatchObject({
    ok: false,
    message: expect.stringMatching(/\(1:\d+\)/),
  })
})

test.each([
  ["if", "const bad = false\nif (bad)\n  <text>Bad</text>\n<text>End</text>", ["End"]],
  ["if that holds", "if (true) // why\n\n  <text>Good</text>\n<text>End</text>", ["Good", "End"]],
  ["if and else", "if (false)\n  <text>A</text>\nelse\n  <text>B</text>\n<text>End</text>", ["B", "End"]],
  ["else if", "if (false)\n  <text>A</text>\nelse if (true)\n  <text>B</text>\nelse\n  <text>C</text>", ["B"]],
  ["for", "for (const n of [1, 2])\n  <text>{n}</text>\n<text>End</text>", [1, 2, "End"]],
  ["while", "let n = 0\nwhile (n++ < 2)\n  <text>{n}</text>\n<text>End</text>", [1, 2, "End"]],
  ["do while", "let n = 0\ndo {\n  n++\n} while (n < 2)\n<text>{n}</text>", [2]],
  ["nested headers", "for (const n of [1, 2])\n  if ((n + 1) % 2)\n    <text>{n}</text>", [2]],
  ["a call named like one", 'const own = Symbol.for("x")\n<text>End</text>', ["End"]],
])("%s without braces guards the element on the next line", (_name, source, shown) => {
  expect(run(source).map((root) => (root as { children: Array<unknown> }).children[0])).toEqual(shown)
})
