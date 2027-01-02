import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { gradeReply } from "./grade.ts"

const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8")
const example = (name: string) => read(`../../packages/message-ui/examples/${name}.md`)

test.each(["weather", "cost", "table", "form", "gallery"])("the %s example gets full marks", async (name) => {
  const expectation = name === "form" || name === "gallery" ? "reply" : "ui"
  const grade = await gradeReply(example(name), { expect: expectation })
  expect(grade).toMatchObject({ formatFits: true, parsesAndRuns: true, allowedOnly: true, problems: [] })
  expect(grade.offersReply).toBe(expectation === "reply" ? true : null)
  expect(grade.firstControlAt).toBeLessThan(1)
})

test("the probe checks a computed answer", async () => {
  const probe = (shows: string) => ({ set: { type: ["slider"], label: "seats", value: 10 }, shows })
  expect((await gradeReply(example("cost"), { expect: "ui", probe: probe("1,920") })).probe).toBe(true)
  expect((await gradeReply(example("cost"), { expect: "ui", probe: probe("9,999") })).probe).toBe(false)
})

test.each([
  ["syntax", { parsesAndRuns: false }],
  ["html", { allowedOnly: false }],
  ["dead-control", { controls: 1, controlsThatWork: 0 }],
  ["crash-on-use", { controls: 1, controlsThatWork: 0, problems: [expect.stringContaining("missing")] }],
])("the %s fixture is caught", async (name, expected) => {
  expect(await gradeReply(read(`fixtures/${name}.md`), { expect: "ui" })).toMatchObject(expected)
})

test("a picker that needs exactly two choices can still reply", async () => {
  const text = `\`\`\`ui
const [picked, setPicked] = useState([])
{["a", "b", "c", "d"].map((name) => <button key={name} pressed={picked.includes(name)} disabled={picked.length === 2 && !picked.includes(name)}
  onClick={() => setPicked(picked.includes(name) ? picked.filter((x) => x !== name) : [...picked, name])}>{name}</button>)}
<button disabled={picked.length !== 2} onClick={() => reply(picked.join())}>Send</button>
\`\`\``
  expect(await gradeReply(text, { expect: "reply" })).toMatchObject({
    controls: 4,
    controlsThatWork: 4,
    offersReply: true,
  })
})

test("a reset button counts as working, because it needs something to reset", async () => {
  const text = `\`\`\`ui
const [n, setN] = useState(1)
<slider label="Seats" value={n} onChange={(e) => setN(e.target.value)} />
<button onClick={() => setN(1)}>Reset</button>
\`\`\``
  expect(await gradeReply(text, { expect: "ui" })).toMatchObject({ controls: 2, controlsThatWork: 2 })
})

test("UI on a plain question does not fit", async () => {
  expect((await gradeReply(example("cost"), { expect: "markdown" })).formatFits).toBe(false)
  expect((await gradeReply("It means the server is a teapot.", { expect: "markdown" })).formatFits).toBe(true)
})

test.each([
  ["throws", "missing()"],
  ["does nothing", ""],
])("the probe fails a fixed answer whose control %s", async (_name, body) => {
  const text = `\`\`\`ui\n<slider label="Seats" value={1} onChange={() => { ${body} }} />\n<text>1,920</text>\n\`\`\``
  const probe = { set: { type: ["slider"], label: "seats", value: 10 }, shows: "1,920" }
  expect((await gradeReply(text, { expect: "ui", probe })).probe).toBe(false)
})
