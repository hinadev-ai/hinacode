import { Option, Schema } from "effect"

const CLAUDE_TIER_VARIABLES = [
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
]

const CLAUDE_BYPASS_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_MANTLE",
]

const capabilities = (efforts: ReadonlyArray<string>) => [
  "effort",
  ...(efforts.includes("xhigh") ? ["xhigh_effort"] : []),
  ...(efforts.includes("max") ? ["max_effort"] : []),
]

const ExtraBody = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

const extraBody = (inherited: string | undefined, fast: boolean): Record<string, string> => {
  const { speed: _, ...fields }: Readonly<Record<string, unknown>> = Option.getOrElse(
    Schema.decodeUnknownOption(ExtraBody)(inherited),
    () => ({}),
  )
  return { CLAUDE_CODE_EXTRA_BODY: JSON.stringify(fast ? { ...fields, speed: "fast" } : fields) }
}

export interface ClaudeProxyEnvOptions {
  readonly origin: string
  readonly key: string
  readonly model: string
  readonly efforts: ReadonlyArray<string>
  readonly fastMode: boolean
  readonly inheritedExtraBody?: string | undefined
}

export const claudeProxyEnv = ({
  origin,
  key,
  model,
  efforts,
  fastMode,
  inheritedExtraBody = process.env["CLAUDE_CODE_EXTRA_BODY"],
}: ClaudeProxyEnvOptions): Record<string, string> => ({
  ...Object.fromEntries(CLAUDE_BYPASS_VARIABLES.map((variable) => [variable, ""])),
  ANTHROPIC_BASE_URL: origin,
  ANTHROPIC_AUTH_TOKEN: key,
  ...Object.fromEntries(CLAUDE_TIER_VARIABLES.map((variable) => [variable, model])),
  ...(efforts.length > 0 && {
    CLAUDE_CODE_MODEL_CAPABILITIES: `${model.toLowerCase()}=${capabilities(efforts).join(",")}`,
  }),
  ...extraBody(inheritedExtraBody, fastMode),
})
