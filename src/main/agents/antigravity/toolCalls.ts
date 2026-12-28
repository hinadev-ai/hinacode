import { basename } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Effect, Option, Schema } from "effect"
import type { McpSchema } from "effect/ai"
import type { ToolCallFields } from "../acp/protocol.ts"

const McpCall = Schema.Struct({
  ServerName: Schema.String,
  ToolName: Schema.String,
  Arguments: Schema.optional(Schema.Unknown),
})
const decodeMcpCall = Schema.decodeUnknownOption(McpCall)

const CallMeta = Schema.Struct({
  "antigravity.google/artifacts_dir": Schema.String,
  "antigravity.google/conversation_id": Schema.String,
  progressToken: Schema.String,
})
const decodeCallMeta = Schema.decodeUnknownOption(CallMeta)

const TextContent = Schema.Struct({
  type: Schema.Literal("content"),
  content: Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
})
const decodeTextContent = Schema.decodeUnknownOption(TextContent)

interface KeptImage {
  readonly type: "image"
  readonly data: string
  readonly mimeType: string
}

interface ToolCall {
  readonly tool: string
  readonly input: unknown
}

interface KeptResult extends ToolCall {
  readonly images: ReadonlyArray<KeptImage>
}

type KeptResults = Map<string, KeptResult>

const MAX_KEPT_RESULTS = 32
const runningConversations = new Map<string, KeptResults>()

// FIXME: agy writes an MCP result's images to files and sends only their paths over ACP
const OFFLOADED_IMAGE =
  /\n?\[Resource offloaded to file:\/\/[^[\]\n]*\/([^/[\]\n]+)\/\.system_generated\/steps\/(\d+)\/media_(\d+)\.\w+\]/g

export const keepResultImages = (
  metadata: unknown,
  { tool, input }: ToolCall,
  content: ReadonlyArray<typeof McpSchema.ContentBlock.Type>,
) => {
  const meta = Option.getOrUndefined(decodeCallMeta(metadata))
  const step = meta && /:(\d+)$/.exec(meta.progressToken)?.[1]
  if (meta === undefined || step === undefined) return
  const conversation = meta["antigravity.google/conversation_id"]
  const kept = runningConversations.get(conversation)
  if (kept === undefined || basename(meta["antigravity.google/artifacts_dir"]) !== conversation) return
  const images = content.flatMap((block): ReadonlyArray<KeptImage> =>
    block.type === "image"
      ? [{ type: "image", data: Buffer.from(block.data).toString("base64"), mimeType: block.mimeType }]
      : [],
  )
  if (images.length === 0) return
  kept.set(step, { tool, input, images })
  const [oldest] = kept.keys()
  if (kept.size > MAX_KEPT_RESULTS && oldest !== undefined) kept.delete(oldest)
}

const withKeptImages = (
  content: ReadonlyArray<unknown>,
  conversation: string,
  call: ToolCall,
  results: KeptResults,
): ReadonlyArray<unknown> => {
  const texts = content.map((block) => Option.getOrUndefined(decodeTextContent(block))?.content.text)
  const pointers = texts.flatMap((text) => [...(text ?? "").matchAll(OFFLOADED_IMAGE)])
  const [first] = pointers
  const step = first?.[2]
  if (step === undefined || pointers.some((found) => found[1] !== conversation || found[2] !== step)) return content
  const kept = results.get(step)
  if (kept === undefined || kept.tool !== call.tool || !isDeepStrictEqual(kept.input, call.input)) return content
  results.delete(step)
  return content.flatMap((block, position) => {
    const sent = texts[position]
    if (sent === undefined) return [block]
    const found: Array<KeptImage> = []
    const text = sent.replace(OFFLOADED_IMAGE, (pointer, _conversation: string, _step: string, index: string) => {
      const image = kept.images[Number(index)]
      if (image === undefined) return pointer
      found.push(image)
      return ""
    })
    return [
      ...(text === "" ? [] : [{ type: "content", content: { type: "text", text } }]),
      ...found.map((image) => ({ type: "content", content: image })),
    ]
  })
}

const toolFieldsFor =
  (conversation: string, results: KeptResults) =>
  (sent: ToolCallFields): ToolCallFields => {
    const call = sent.name === "call_mcp_tool" ? decodeMcpCall(sent.rawInput) : Option.none()
    if (Option.isNone(call)) return sent
    const { ServerName: server, ToolName: tool, Arguments: rawInput = {} } = call.value
    const mapped = { ...sent, kind: "other", name: `mcp__${server}__${tool}`, rawInput }
    return server === "hinacode" && sent.content != null
      ? { ...mapped, content: withKeptImages(sent.content, conversation, { tool, input: rawInput }, results) }
      : mapped
  }

export const sessionToolFields = (sessionId: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const results: KeptResults = new Map()
      runningConversations.set(sessionId, results)
      return results
    }),
    (results) =>
      Effect.sync(() => {
        if (runningConversations.get(sessionId) === results) runningConversations.delete(sessionId)
      }),
  ).pipe(Effect.map((results) => toolFieldsFor(sessionId, results)))
