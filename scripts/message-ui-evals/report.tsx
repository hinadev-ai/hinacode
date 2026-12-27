import { type ReactNode, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import rounds from "virtual:message-ui-results"
import cost from "../../packages/message-ui/examples/cost.md?raw"
import form from "../../packages/message-ui/examples/form.md?raw"
import gallery from "../../packages/message-ui/examples/gallery.md?raw"
import mixed from "../../packages/message-ui/examples/mixed.md?raw"
import table from "../../packages/message-ui/examples/table.md?raw"
import takes from "../../packages/message-ui/examples/takes.md?raw"
import voices from "../../packages/message-ui/examples/voices.md?raw"
import weather from "../../packages/message-ui/examples/weather.md?raw"
import { Markdown } from "../../src/renderer/components/Markdown.tsx"
import { Button } from "../../src/renderer/components/ui/button.tsx"
import { Slider } from "../../src/renderer/components/ui/slider.tsx"
import { MessageUiScope } from "../../src/renderer/lib/messageUi.ts"
import "./report.css"

const EXAMPLES = {
  "Video takes": takes,
  "Voice samples": voices,
  "Mixed carousel": mixed,
  "City weather": weather,
  "Cost calculator": cost,
  "Service table": table,
  "Release form": form,
  "Clip gallery": gallery,
}
type ExampleName = keyof typeof EXAMPLES
const NAMES = Object.keys(EXAMPLES) as ReadonlyArray<ExampleName>

type Theme = "app" | "light" | "dark"
const hostTheme = document.querySelector<HTMLStyleElement>("#hinacode-theme")
if (hostTheme !== null) document.head.append(hostTheme)
const hostIsDark = /color-scheme:\s*dark/.test(hostTheme?.textContent ?? "")
const applyTheme = (theme: Theme) => {
  if (hostTheme !== null) hostTheme.disabled = theme !== "app"
  document.documentElement.classList.toggle("dark", theme === "app" ? hostIsDark : theme === "dark")
}
applyTheme("app")

function Choice<Value extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: ReadonlyArray<Value>
  value: Value
  onChange: (value: Value) => void
}) {
  return (
    <fieldset aria-label={label} className="flex min-w-0 flex-wrap gap-1">
      {options.map((option) => (
        <Button
          key={option}
          size="sm"
          variant={option === value ? "secondary" : "ghost"}
          aria-pressed={option === value}
          onClick={() => onChange(option)}
        >
          {option}
        </Button>
      ))}
    </fieldset>
  )
}

function Reply({
  id,
  text,
  streaming = false,
  narrow = false,
}: {
  id: string
  text: string
  streaming?: boolean
  narrow?: boolean
}) {
  return (
    <div className={narrow ? "max-w-90" : undefined}>
      <MessageUiScope value={{ part: id, threadId: "demo" }}>
        <Markdown text={text} streaming={streaming} />
      </MessageUiScope>
    </div>
  )
}

function Section({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 border-t border-border pt-8">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold text-balance">{title}</h2>
        <p className="max-w-prose text-sm text-muted-foreground">{intro}</p>
      </div>
      {children}
    </section>
  )
}

function Source({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
      {text}
    </pre>
  )
}

function Examples() {
  const [name, setName] = useState<ExampleName>("Video takes")
  const [width, setWidth] = useState<"Full width" | "Phone width">("Full width")
  const [view, setView] = useState<"Result" | "Source">("Result")
  return (
    <Section
      title="Try the examples"
      intro="Each one is a full reply: Markdown plus one ui block. All data is made up, and the clips and tones were generated for this page. Sending asks you to confirm first and goes nowhere here. Full screen may be blocked in this frame, and a browser without H.264 or AAC cannot open takes 1 and 3 or the Bright sample."
    >
      <Choice label="Example" options={NAMES} value={name} onChange={setName} />
      <div className="flex flex-wrap gap-3">
        <Choice label="Width" options={["Full width", "Phone width"]} value={width} onChange={setWidth} />
        <Choice label="View" options={["Result", "Source"]} value={view} onChange={setView} />
      </div>
      {view === "Result" ? (
        <Reply key={name} id={`example-${name}`} text={EXAMPLES[name]} narrow={width === "Phone width"} />
      ) : (
        <Source text={EXAMPLES[name]} />
      )}
    </Section>
  )
}

const CHARS_PER_TICK = 6

function Replay() {
  const [name, setName] = useState<ExampleName>("Cost calculator")
  const [run, setRun] = useState(0)
  const [length, setLength] = useState(0)
  const [playing, setPlaying] = useState(false)
  const text = EXAMPLES[name]
  useEffect(() => {
    if (!playing) return undefined
    const timer = setInterval(() => setLength((shown) => Math.min(shown + CHARS_PER_TICK, text.length)), 50)
    return () => clearInterval(timer)
  }, [playing, text])
  const done = length >= text.length
  const restart = (next: ExampleName) => {
    setName(next)
    setRun((count) => count + 1)
    setLength(0)
    setPlaying(true)
  }
  return (
    <Section
      title="Watch a reply stream"
      intro="Press play, then use the first control before the reply ends. It keeps the value you set."
    >
      <Choice label="Reply to stream" options={NAMES} value={name} onChange={restart} />
      <div className="flex min-w-0 items-center gap-3">
        <Button size="sm" onClick={() => (done || length === 0 ? restart(name) : setPlaying(!playing))}>
          {done ? "Play again" : playing ? "Pause" : "Play"}
        </Button>
        <Slider
          aria-label="Characters received"
          value={length}
          max={text.length}
          onValueChange={(next) => {
            setPlaying(false)
            setLength(next)
          }}
        />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {length} of {text.length}
        </span>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <Source text={text.slice(0, length) || " "} />
        <div className="min-h-60 min-w-0">
          <Reply key={`${name}-${run}`} id={`replay-${name}-${run}`} text={text.slice(0, length)} streaming={!done} />
        </div>
      </div>
    </Section>
  )
}

const percent = (value: number | null) => (value === null ? "–" : `${Math.round(value * 100)}%`)
const seconds = (value: number | null) => (value === null ? "–" : `${value.toFixed(1)} s`)

type Round = (typeof rounds)[number]

const MEASURES: ReadonlyArray<{ label: string; of: (row: Round["summary"][number]) => string }> = [
  { label: "Replies graded", of: (row) => `${row.asked - row.callsFailed} of ${row.asked}` },
  { label: "Right choice of UI or Markdown", of: (row) => row.formatFits },
  { label: "UI ran without errors", of: (row) => row.parsesAndRuns },
  { label: "Only allowed elements and props", of: (row) => row.allowedOnly },
  { label: "Controls that did something", of: (row) => row.controlsThatWork },
  { label: "Could send a reply when it should", of: (row) => row.offersReply },
  { label: "Right number after a change", of: (row) => row.probe },
  { label: "No axe violations", of: (row) => row.axeClean },
  { label: "Fits at 360 px", of: (row) => row.fitsNarrow },
  { label: "First control, share of reply", of: (row) => percent(row.medianFirstControlAt) },
  { label: "First control, time", of: (row) => seconds(row.medianFirstControlSeconds) },
  { label: "Whole reply, time", of: (row) => seconds(row.medianSeconds) },
  { label: "Output tokens, median", of: (row) => String(row.medianOutputTokens ?? "–") },
  { label: "Judge: right format", of: (row) => row.judgeFormatRight },
  { label: "Judge: looks, out of 5", of: (row) => row.judgeVisualMean?.toFixed(1) ?? "–" },
]

const CONDITIONS = { guide: "with the guide", baseline: "Markdown only" }
const none = (value: string) => (value === "0/0" ? "–" : value.replace("/", " of "))

function Results({ title, intro, results }: { title: string; intro: string; results: Round }) {
  const [id, setId] = useState(results.results[0]?.id ?? "")
  const [show, setShow] = useState<"All" | "With problems">("All")
  const flagged = (result: Round["results"][number]) =>
    result.failure !== null ||
    result.grade?.formatFits === false ||
    result.grade?.probe === false ||
    result.grade?.offersReply === false ||
    (result.grade?.problems.length ?? 0) > 0 ||
    (result.grade !== null && result.grade.controlsThatWork < result.grade.controls) ||
    (result.rendered?.violations.length ?? 0) > 0 ||
    result.verdict?.format === "wrong"
  const listed = results.results.filter((result) => show === "All" || flagged(result))
  const picked = listed.find((result) => result.id === id) ?? listed[0]
  return (
    <Section title={title} intro={intro}>
      <section
        aria-label={title}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroller needs focus to scroll from the keyboard.
        tabIndex={0}
        className="min-w-0 overflow-x-auto"
      >
        <table className="w-full min-w-150 text-sm">
          <thead>
            <tr className="border-b border-border text-start">
              <th scope="col" className="py-2 pe-3 text-start font-medium">
                Measure
              </th>
              {results.summary.map((row) => (
                <th
                  key={`${row.model}-${row.condition}`}
                  scope="col"
                  className="px-3 py-2 text-end align-bottom font-medium"
                >
                  {row.model}
                  <span className="block text-xs font-normal text-muted-foreground">{CONDITIONS[row.condition]}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MEASURES.map((measure) => (
              <tr key={measure.label} className="border-b border-border/60">
                <th scope="row" className="py-2 pe-3 text-start font-normal">
                  {measure.label}
                </th>
                {results.summary.map((row) => (
                  <td key={`${row.model}-${row.condition}`} className="px-3 py-2 text-end tabular-nums">
                    {none(measure.of(row))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <h3 className="pt-4 text-base font-semibold">Read every reply</h3>
      <Choice label="Replies to list" options={["All", "With problems"]} value={show} onChange={setShow} />
      <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
        Reply
        <select
          value={picked?.id}
          onChange={(event) => setId(event.target.value)}
          className="h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm font-normal outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {listed.map((result) => (
            <option key={result.id} value={result.id}>
              {result.prompt.id}, {result.model}, {CONDITIONS[result.condition]}
            </option>
          ))}
        </select>
      </label>
      {picked !== undefined && (
        <div className="flex min-w-0 flex-col gap-3">
          <p className="rounded-lg bg-muted p-3 text-sm wrap-anywhere">{picked.prompt.prompt}</p>
          <ul className="flex flex-col gap-1 text-xs wrap-anywhere text-muted-foreground">
            {picked.failure !== null && <li>The call failed: {picked.failure}</li>}
            {picked.grade !== null && (
              <li>
                {picked.grade.formatFits ? "Right format for the request." : "Wrong format for the request."}{" "}
                {picked.grade.controls > 0 &&
                  `${picked.grade.controlsThatWork} of ${picked.grade.controls} controls did something.`}{" "}
                {picked.answer?.usage.output} output tokens.
              </li>
            )}
            {[...(picked.grade?.problems ?? []), ...(picked.rendered?.violations ?? [])].map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
            {picked.verdict !== null && (
              <li>
                Judge: {picked.verdict.format} format, {picked.verdict.visual} out of 5 for looks.{" "}
                {picked.verdict.reason}
              </li>
            )}
          </ul>
          {picked.answer !== null && <Reply key={picked.id} id={picked.id} text={picked.answer.text} />}
        </div>
      )}
    </Section>
  )
}

const LESSONS = [
  "In the pilot, both models asked for form details in prose in three prompts: the release form, the restaurant booking and the quiz. The guide now says to put several questions in one form. In round 2 both models did, in all three.",
  "Five pilot replies by Claude showed raw key names such as name and cat in a table header. The guide now asks for a label on every column. All ten tables in round 2 had one.",
  "Round 2 found two bugs in the app. A reply that began with a block swallowed the text after it, so four of Claude's replies fell back to source. A number field changed text state to a number, which stopped two of GPT's replies. Both are fixed, and the scores come from the same replies drawn again after the fixes.",
  "In the pilot, Claude's weather cards had no city name because a box label was only for screen readers. It is visible now.",
  "UI did not cost more tokens. On the three pilot requests that got UI with the guide and Markdown without it, Claude wrote 2,983 output tokens against 3,918, and GPT wrote 1,381 against 3,319.",
  "The time to the first control includes the model's thinking. Claude's text arrived in a late burst here, so these runs say little about how early a control appears.",
]

function Lessons() {
  return (
    <Section title="What we learned" intro="Found by reading the replies and their screenshots, not only the scores.">
      <ul className="flex max-w-prose list-disc flex-col gap-2 ps-5 text-sm">
        {LESSONS.map((lesson) => (
          <li key={lesson}>{lesson}</li>
        ))}
      </ul>
    </Section>
  )
}

const THEMES = { App: "app", Light: "light", Dark: "dark" } as const

const [pilot, round] = rounds

function Report() {
  const [theme, setTheme] = useState<keyof typeof THEMES>("App")
  return (
    <main className="mx-auto flex max-w-4xl min-w-0 flex-col gap-10 px-4 py-8 text-foreground">
      <header className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">Interactive replies</h1>
        <p className="max-w-prose text-sm">
          An agent can write JSX and JavaScript in its reply. HinaCode runs that code in a sealed sandbox and draws the
          result with its own components. This page uses the same code as the app, so everything below works.
        </p>
        <Choice
          label="Theme"
          options={["App", "Light", "Dark"]}
          value={theme}
          onChange={(next) => {
            applyTheme(THEMES[next])
            setTheme(next)
          }}
        />
      </header>
      <Examples />
      <Replay />
      <Lessons />
      {round !== undefined && (
        <Results
          title="Round 2: questions, labels and media"
          intro="14 prompts per model, one run each: the 8 pilot prompts about questions and tables, and 6 new ones about media. The guide changed, so do not add these to the pilot. Clips named in these replies did not exist, so sample clips stand in for them. Web media shows the web app's version, which is why the judge marked one reply down. Each model also answered 2 prompts without the guide."
          results={round}
        />
      )}
      {pilot !== undefined && (
        <Results
          title="Pilot results"
          intro="The first run, with the first guide and no media. Two models, one run per prompt. The sample is small, so read these as a check that the approach works, not as a ranking. Each model's replies were judged by the other model."
          results={pilot}
        />
      )}
    </main>
  )
}

createRoot(document.querySelector("#report")!).render(<Report />)
