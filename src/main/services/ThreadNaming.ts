import { Context, Duration, Effect, Layer, Schema } from "effect"
import type { Message, Settings as SettingsSchema, Thread } from "../../shared/domain.ts"
import { installedBinary } from "../agents/binary.ts"
import { AgentError } from "../agents/provider.ts"
import { isPlaceholderBranch, slugifyBranch } from "./branchName.ts"
import type { NotFoundError, PersistenceError } from "./errors.ts"
import { Events } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"
import { Worktrees } from "./Worktrees.ts"

const Suggestion = Schema.Struct({ title: Schema.String, branch: Schema.String })

const SUGGESTION_JSON_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" }, branch: { type: "string" } },
  required: ["title", "branch"],
  additionalProperties: false,
}

const systemPrompt = (branchNamingInstructions: string) => {
  const base = `You name coding tasks in a developer's sidebar. Given the developer's messages in a task, inside <messages>, reply with:
- title: at most 50 characters, sentence case, no trailing period, in the language of the message
- branch: 2 to 5 lowercase English words joined by hyphens, unless the developer's rules inside <branch_naming> say otherwise`
  const rules = branchNamingInstructions.trim()
  return rules === "" ? base : `${base}\n\n<branch_naming>\n${rules}\n</branch_naming>`
}

type NamingSettings = Pick<SettingsSchema, "textGenerationModel" | "branchNamingInstructions">

const PROMPT_LIMIT = 4000
const ELISION = "\n\n[…]\n\n"
const HALF_LIMIT = Math.floor((PROMPT_LIMIT - ELISION.length) / 2)

const firstAndLatest = (text: string) =>
  text.length <= PROMPT_LIMIT ? text : `${text.slice(0, HALF_LIMIT)}${ELISION}${text.slice(-HALF_LIMIT)}`

type NamingScope = "title" | "titleAndBranch"

export class ThreadNaming extends Context.Service<
  ThreadNaming,
  {
    readonly nameFromPrompt: (thread: Thread, prompt: string, scope: NamingScope) => Effect.Effect<void>
    readonly regenerateTitle: (threadId: string) => Effect.Effect<Thread, AgentError | PersistenceError | NotFoundError>
  }
>()("hinacode/ThreadNaming") {}

export const suggest = (settings: NamingSettings, prompt: string) =>
  Effect.gen(function* () {
    const pathToClaudeCodeExecutable = yield* installedBinary("claude", "claude")
    const output = yield* Effect.tryPromise({
      try: async (signal) => {
        const abortController = new AbortController()
        signal.addEventListener("abort", () => abortController.abort())
        const { query } = await import("@anthropic-ai/claude-agent-sdk")
        const stream = query({
          prompt: `<messages>\n${firstAndLatest(prompt)}\n</messages>`,
          options: {
            env: { ...process.env },
            pathToClaudeCodeExecutable,
            model: settings.textGenerationModel,
            effort: "low",
            systemPrompt: systemPrompt(settings.branchNamingInstructions),
            tools: [],
            settingSources: [],
            persistSession: false,
            outputFormat: { type: "json_schema", schema: SUGGESTION_JSON_SCHEMA },
            abortController,
          },
        })
        for await (const message of stream) {
          if (message.type !== "result") continue
          if (message.subtype !== "success") throw new Error(message.errors.join("\n") || message.subtype)
          if (message.is_error) throw new Error(message.result || "Claude Code returned an error")
          return message.structured_output
        }
        throw new Error("Claude Code ended without a result")
      },
      catch: (cause) =>
        new AgentError({
          provider: "claude",
          message: `Failed to name thread: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    }).pipe(Effect.timeout(Duration.seconds(60)))
    return yield* Schema.decodeUnknownEffect(Suggestion)(output)
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof AgentError
        ? cause
        : new AgentError({ provider: "claude", message: `Failed to name thread: ${cause.message}` }),
    ),
  )

const userText = (messages: ReadonlyArray<Message>) =>
  messages
    .filter((message) => message.role === "user")
    .map((message) => message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"))
    .filter((text) => text.trim() !== "")
    .join("\n\n---\n\n")

const make = Effect.gen(function* () {
  const threads = yield* Threads
  const worktrees = yield* Worktrees
  const settings = yield* Settings
  const events = yield* Events
  const messages = yield* Messages

  const nameFromPrompt = (thread: Thread, prompt: string, scope: NamingScope) =>
    Effect.gen(function* () {
      const suggestion = yield* suggest(yield* settings.get, prompt)
      const current = yield* threads.get(thread.id)
      const title = suggestion.title.trim()
      if (title !== "" && current.title === thread.title) {
        const renamed = yield* threads.update({ id: thread.id, title })
        yield* events.publish({ type: "thread.updated", thread: renamed })
      }
      const branch = slugifyBranch(suggestion.branch)
      if (scope === "titleAndBranch" && current.worktreeId !== null && branch !== "") {
        const worktree = yield* worktrees.get(current.worktreeId)
        if (isPlaceholderBranch(worktree.branch, thread)) yield* worktrees.renameBranch(worktree.id, branch)
      }
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("thread naming failed", cause)))

  const regenerateTitle = (threadId: string) =>
    Effect.gen(function* () {
      const before = yield* threads.get(threadId)
      const prompt = userText(yield* messages.list(threadId))
      if (prompt === "") return before
      const title = (yield* suggest(yield* settings.get, prompt)).title.trim()
      const current = yield* threads.get(threadId)
      if (title === "" || title === current.title || current.title !== before.title) return current
      const renamed = yield* threads.update({ id: threadId, title })
      yield* events.publish({ type: "thread.updated", thread: renamed })
      return renamed
    })

  return ThreadNaming.of({ nameFromPrompt, regenerateTitle })
})

export const layer = Layer.effect(ThreadNaming, make)
