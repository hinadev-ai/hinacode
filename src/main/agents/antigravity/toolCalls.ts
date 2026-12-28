import { basename } from "node:path"
import { Option, Schema } from "effect"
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

const MAX_KEPT_RESULTS = 32
const keptImages = new Map<string, ReadonlyArray<KeptImage>>()

const stepKey = (conversation: string, step: string) => `${conversation}/${step}`

// FIXME: agy writes an MCP result's images to files and sends only their paths over ACP
const OFFLOADED_IMAGE =
  /\n?\[Resource offloaded to file:\/\/[^\]\n]*\/([^/\]\n]+)\/\.system_generated\/steps\/(\d+)\/media_(\d+)\.\w+\]/g

export const keepResultImages = (metadata: unknown, content: ReadonlyArray<typeof McpSchema.ContentBlock.Type>) => {
  const meta = Option.getOrUndefined(decodeCallMeta(metadata))
  const step = meta && /:(\d+)$/.exec(meta.progressToken)?.[1]
  if (meta === undefined || step === undefined) return
  const images = content.flatMap((block): ReadonlyArray<KeptImage> =>
    block.type === "image"
      ? [{ type: "image", data: Buffer.from(block.data).toString("base64"), mimeType: block.mimeType }]
      : [],
  )
  if (images.length === 0) return
  keptImages.set(stepKey(basename(meta["antigravity.google/artifacts_dir"]), step), images)
  const [oldest] = keptImages.keys()
  if (keptImages.size > MAX_KEPT_RESULTS && oldest !== undefined) keptImages.delete(oldest)
}

const withKeptImages = (block: unknown): ReadonlyArray<unknown> => {
  const decoded = Option.getOrUndefined(decodeTextContent(block))
  if (decoded === undefined) return [block]
  const found: Array<KeptImage> = []
  const text = decoded.content.text.replace(
    OFFLOADED_IMAGE,
    (marker, conversation: string, step: string, index: string) => {
      const image = keptImages.get(stepKey(conversation, step))?.[Number(index)]
      if (image === undefined) return marker
      found.push(image)
      return ""
    },
  )
  return [
    ...(text === "" ? [] : [{ type: "content", content: { type: "text", text } }]),
    ...found.map((content) => ({ type: "content", content })),
  ]
}

export const toolFields = (sent: ToolCallFields): ToolCallFields => {
  const call = sent.name === "call_mcp_tool" ? decodeMcpCall(sent.rawInput) : Option.none()
  if (Option.isNone(call)) return sent
  const { ServerName: server, ToolName: tool, Arguments: rawInput = {} } = call.value
  return {
    ...sent,
    kind: "other",
    name: `mcp__${server}__${tool}`,
    rawInput,
    ...(server === "hinacode" && sent.content != null && { content: sent.content.flatMap(withKeptImages) }),
  }
}
