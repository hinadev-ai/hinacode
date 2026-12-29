import { Option, Predicate, Schema } from "effect"
import type { Question, QuestionAnswers } from "../../../shared/agent.ts"
import type { AcpDialect, ClientRequest } from "../acp/dialect.ts"
import type { ToolCallFields } from "../acp/protocol.ts"

const ToolMeta = Schema.Struct({ "x.ai/tool": Schema.Struct({ name: Schema.String }) })
const decodeToolMeta = Schema.decodeUnknownOption(ToolMeta)

const McpCall = Schema.Struct({ tool_name: Schema.String, tool_input: Schema.optional(Schema.Unknown) })
const decodeMcpCall = Schema.decodeUnknownOption(McpCall)

const ListDir = Schema.Struct({ target_directory: Schema.String })
const decodeListDir = Schema.decodeUnknownOption(ListDir)

const toolNames: Record<string, string> = {
  list_dir: "Glob",
  search_tool: "ToolSearch",
  spawn_subagent: "Task",
}

const isWebSearch = ({ rawInput }: ToolCallFields) =>
  Predicate.isObject(rawInput) && rawInput["variant"] === "WebSearch"

export const toolFields = (sent: ToolCallFields): ToolCallFields => {
  const fields = sent.status == null && sent.kind != null ? { ...sent, status: "in_progress" } : sent
  if (isWebSearch(fields)) return { ...fields, kind: "other", name: "WebSearch" }
  const meta = decodeToolMeta(fields._meta)
  if (Option.isNone(meta)) return fields
  const { name } = meta.value["x.ai/tool"]
  const mcp = name === "use_tool" ? decodeMcpCall(fields.rawInput) : Option.none()
  if (Option.isSome(mcp)) {
    return { ...fields, name: `mcp__${mcp.value.tool_name}`, rawInput: mcp.value.tool_input ?? {} }
  }
  const listed = name === "list_dir" ? decodeListDir(fields.rawInput) : Option.none()
  const rawInput = Option.isSome(listed) ? { path: listed.value.target_directory } : fields.rawInput
  return { ...fields, name: toolNames[name] ?? name, rawInput }
}

const AskUserQuestion = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      question: Schema.String,
      options: Schema.Array(
        Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.NullOr(Schema.String)) }),
      ),
      multiSelect: Schema.optional(Schema.NullOr(Schema.Boolean)),
    }),
  ),
})
type AskUserQuestion = typeof AskUserQuestion.Type
const decodeAskUserQuestion = Schema.decodeUnknownOption(AskUserQuestion)

const ExitPlanMode = Schema.Struct({
  toolCallId: Schema.String,
  planContent: Schema.optional(Schema.NullOr(Schema.String)),
})
const decodeExitPlanMode = Schema.decodeUnknownOption(ExitPlanMode)

const toQuestion = ({ question, options, multiSelect }: AskUserQuestion["questions"][number]): Question => ({
  id: question,
  header: "",
  question,
  options: options.map(({ label, description }) => ({ label, description: description ?? "" })),
  multiSelect: multiSelect ?? false,
  allowsText: true,
  secret: false,
})

const OWN_ANSWER = "Other"

const answerReply = (questions: AskUserQuestion["questions"], answers: QuestionAnswers) => {
  const answered = questions.flatMap(({ question, options }) => {
    const values = answers[question] ?? []
    if (values.length === 0) return []
    const labels = new Set(options.map(({ label }) => label))
    const own = values.filter((value) => !labels.has(value))
    const chosen = values.filter((value) => labels.has(value))
    return [{ question, labels: own.length > 0 ? [...chosen, OWN_ANSWER] : chosen, notes: own.join("\n") }]
  })
  if (answered.length === 0) return { outcome: "cancelled" }
  return {
    outcome: "accepted",
    answers: Object.fromEntries(answered.map(({ question, labels }) => [question, labels])),
    annotations: Object.fromEntries(
      answered.flatMap(({ question, notes }) => (notes === "" ? [] : [[question, { notes }]])),
    ),
  }
}

const planReply = (approved: boolean, note?: string) => {
  if (approved) return { outcome: "approved" }
  return note === undefined ? { outcome: "abandoned" } : { outcome: "request_changes", feedback: note }
}

export const clientRequest = (method: string, params: unknown): ClientRequest | null => {
  switch (method) {
    case "_x.ai/ask_user_question":
      return Option.match(decodeAskUserQuestion(params), {
        onNone: () => null,
        onSome: ({ questions }) => ({
          kind: "questions",
          questions: questions.map(toQuestion),
          reply: (answers) => answerReply(questions, answers),
        }),
      })
    case "_x.ai/exit_plan_mode":
      return Option.match(decodeExitPlanMode(params), {
        onNone: () => null,
        onSome: ({ toolCallId, planContent }) => ({
          kind: "plan",
          toolCallId,
          plan: planContent ?? "",
          reply: planReply,
        }),
      })
    default:
      return null
  }
}

const TurnMeta = Schema.Struct({
  totalTokens: Schema.Number,
  usage: Schema.Struct({ inputTokens: Schema.Number, outputTokens: Schema.Number }),
})
const decodeTurnMeta = Schema.decodeUnknownOption(TurnMeta)

const ModelMeta = Schema.Struct({
  totalContextTokens: Schema.optional(Schema.Number),
  reasoningEfforts: Schema.optional(
    Schema.Array(Schema.Struct({ value: Schema.String, default: Schema.optional(Schema.Boolean) })),
  ),
})
const decodeModelMeta = Schema.decodeUnknownOption(ModelMeta)

export const grokDialect: AcpDialect = {
  instructions: `<background-work>
Background commands, monitors and sub-agents stop when you finish your reply, and nothing wakes you afterwards. Run sub-agents in the foreground, and wait for background work with \`get_command_or_subagent_output\` before you finish.
</background-work>`,
  planTool: "todo_write",
  authMethod: (offered) =>
    process.env["XAI_API_KEY"]?.trim() && !offered.includes("cached_token") ? "xai.api_key" : null,
  toolFields,
  clientRequest,
  denialMeta: (note) => ({
    followup_message:
      note === undefined ? "The user denied this tool call" : `The user denied this tool call and said: ${note}`,
  }),
  turnReport: (meta) =>
    Option.match(decodeTurnMeta(meta), {
      onNone: () => null,
      onSome: ({ totalTokens, usage }) => ({ ...usage, contextTokens: totalTokens }),
    }),
  modelDetails: (meta) => {
    const details = Option.getOrUndefined(decodeModelMeta(meta))
    return {
      contextWindow: details?.totalContextTokens ?? null,
      defaultEffort: details?.reasoningEfforts?.find((effort) => effort.default === true)?.value ?? null,
    }
  },
}
