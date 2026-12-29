import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface Usage {
  readonly input: number
  readonly output: number
  readonly reasoning: number | null
}

export interface Answer {
  readonly text: string
  readonly usage: Usage
  readonly seconds: number
  readonly deltas: ReadonlyArray<{ readonly at: number; readonly chars: number }>
}

interface Ask {
  readonly model: string
  readonly prompt: string
  readonly instructions?: string
  readonly images?: ReadonlyArray<string>
  readonly schema?: object
}

interface Json {
  readonly type?: string
  readonly event?: { readonly delta?: { readonly type?: string; readonly text?: string } }
  readonly is_error?: boolean
  readonly result?: string
  readonly item?: { readonly type?: string; readonly text?: string }
  readonly usage?: Readonly<Record<string, number | undefined>>
}

const TIMEOUT_MS = 5 * 60_000

const run = (command: string, args: ReadonlyArray<string>, input: string, cwd: string, onLine: (line: Json) => void) =>
  new Promise<void>((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], timeout: TIMEOUT_MS })
    let buffer = ""
    let errors = ""
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString()
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      try {
        for (const line of lines) if (line.startsWith("{")) onLine(JSON.parse(line) as Json)
      } catch (error) {
        fail(error)
        child.kill()
      }
    })
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()))
    child.on("error", fail)
    child.on("close", (code) => {
      if (code === 0) done()
      else fail(new Error(`${command} exited with ${code}: ${errors.slice(-500)}`))
    })
    child.stdin.end(input)
  })

const askClaude = async ({ model, prompt, instructions, images = [] }: Ask, cwd: string): Promise<Answer> => {
  const started = performance.now()
  let text = ""
  let usage: Usage = { input: 0, output: 0, reasoning: null }
  const deltas: Array<{ at: number; chars: number }> = []
  const tools = images.length > 0 ? ["--tools", "Read", "--allowedTools", "Read"] : ["--tools", ""]
  await run(
    "claude",
    [
      "-p",
      "--model",
      model,
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      ...tools,
      ...(instructions === undefined ? [] : ["--append-system-prompt", instructions]),
    ],
    images.length === 0 ? prompt : `${prompt}\n\nRead these image files first, in order:\n${images.join("\n")}`,
    cwd,
    (line) => {
      if (line.type === "stream_event" && line.event?.delta?.type === "text_delta") {
        text += line.event.delta.text ?? ""
        deltas.push({ at: performance.now() - started, chars: text.length })
      }
      if (line.type === "result") {
        if (line.is_error === true) throw new Error(String(line.result))
        const used = line.usage ?? {}
        usage = {
          input:
            (used["input_tokens"] ?? 0) +
            (used["cache_creation_input_tokens"] ?? 0) +
            (used["cache_read_input_tokens"] ?? 0),
          output: used["output_tokens"] ?? 0,
          reasoning: null,
        }
        if (images.length > 0) text = String(line.result)
      }
    },
  )
  return { text, usage, seconds: (performance.now() - started) / 1000, deltas }
}

const askCodex = async ({ model, prompt, instructions, images = [], schema }: Ask, cwd: string): Promise<Answer> => {
  const started = performance.now()
  let text = ""
  let usage: Usage = { input: 0, output: 0, reasoning: null }
  const schemaFile = join(cwd, "schema.json")
  if (schema !== undefined) writeFileSync(schemaFile, JSON.stringify(schema))
  await run(
    "codex",
    [
      "exec",
      "--json",
      "--ephemeral",
      "--ignore-user-config",
      "--ignore-rules",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "--model",
      model,
      ...(instructions === undefined ? [] : ["-c", `developer_instructions=${JSON.stringify(instructions)}`]),
      ...(schema === undefined ? [] : ["--output-schema", schemaFile]),
      ...images.flatMap((image) => ["--image", image]),
      "-",
    ],
    prompt,
    cwd,
    (line) => {
      if (line.type === "item.completed" && line.item?.type === "agent_message") text = String(line.item.text)
      if (line.type === "turn.completed") {
        const used = line.usage ?? {}
        usage = {
          input: used["input_tokens"] ?? 0,
          output: used["output_tokens"] ?? 0,
          reasoning: used["reasoning_output_tokens"] ?? null,
        }
      }
    },
  )
  return { text, usage, seconds: (performance.now() - started) / 1000, deltas: [] }
}

export const ask = async (question: Ask): Promise<Answer> => {
  const cwd = mkdtempSync(join(tmpdir(), "message-ui-eval-"))
  try {
    const answer = await (question.model.startsWith("claude") ? askClaude : askCodex)(question, cwd)
    if (answer.text.trim() === "") throw new Error("The model returned no text.")
    return answer
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
