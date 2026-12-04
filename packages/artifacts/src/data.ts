import { isDeepStrictEqual } from "node:util"
import { z } from "zod"

export const MAX_DATA_NAME_LENGTH = 128
export const MAX_DATA_VALUE_BYTES = 64 * 1024
export const MAX_DATA_BYTES = 1024 * 1024

const nameMessage = `A collection and a key are each 1 to ${MAX_DATA_NAME_LENGTH} characters.`

const DataNameSchema = z.string().min(1, nameMessage).max(MAX_DATA_NAME_LENGTH, nameMessage)

const DataValueSchema = z.custom<Record<string, unknown>>(
  (value) => typeof value === "object" && value !== null && !Array.isArray(value),
  'A value is a JSON object, such as {"choice":"b"}.',
)

export const ArtifactRecordSchema = z.object({
  collection: DataNameSchema,
  key: DataNameSchema,
  version: z.number().int().positive(),
  value: DataValueSchema,
  updatedAt: z.string(),
})

export const ArtifactDataSchema = z.object({ records: z.array(ArtifactRecordSchema) })

const DataWriteSchema = z
  .object({
    collection: DataNameSchema,
    key: DataNameSchema,
    ifVersion: z.number().int("ifVersion is a whole number.").nonnegative("ifVersion is 0 or more.").optional(),
    value: DataValueSchema.optional(),
    remove: z.literal(true).optional(),
  })
  .refine((write) => (write.value === undefined) !== (write.remove === undefined), "Pass either value or remove: true.")

export type ArtifactRecord = z.infer<typeof ArtifactRecordSchema>
export type ArtifactData = z.infer<typeof ArtifactDataSchema>
export type DataFilter = { collection?: string; key?: string }
export type DataWrite = { collection: string; key: string; ifVersion?: number } & (
  | { value: Record<string, unknown> }
  | { remove: true }
)

export type DataWriteOutcome =
  | { type: "invalid"; message: string }
  | { type: "conflict"; current: ArtifactRecord | null }
  | { type: "unchanged"; record: ArtifactRecord | null }
  | { type: "changed"; data: ArtifactData; record: ArtifactRecord | null }

export const emptyData = (): ArtifactData => ({ records: [] })

const serialize = (value: unknown) => {
  try {
    return JSON.stringify(value)
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength

const fileBytes = (data: ArtifactData) => byteLength(`${JSON.stringify(data, null, 2)}\n`)

const names = (record: ArtifactRecord, collection: string, key: string) =>
  record.collection === collection && record.key === key

export const filterData = (data: ArtifactData, { collection, key }: DataFilter = {}) =>
  data.records.filter(
    (record) =>
      (collection === undefined || record.collection === collection) && (key === undefined || record.key === key),
  )

export const applyDataWrite = (data: ArtifactData, input: DataWrite, timestamp: string): DataWriteOutcome => {
  const text = serialize(input)
  if (text instanceof Error) return { type: "invalid", message: `The value is not JSON: ${text.message}` }
  const parsed = DataWriteSchema.safeParse(text === undefined ? undefined : JSON.parse(text))
  if (!parsed.success) return { type: "invalid", message: parsed.error.issues[0]?.message ?? "Invalid data write." }
  const { collection, key, ifVersion, value } = parsed.data

  const current = data.records.find((record) => names(record, collection, key)) ?? null
  if (ifVersion !== undefined && ifVersion !== (current?.version ?? 0)) return { type: "conflict", current }

  if (value === undefined) {
    if (current === null) return { type: "unchanged", record: null }
    return { type: "changed", data: { records: data.records.filter((record) => record !== current) }, record: null }
  }

  const valueBytes = byteLength(JSON.stringify(value))
  if (valueBytes > MAX_DATA_VALUE_BYTES) {
    return {
      type: "invalid",
      message: `The value is ${valueBytes} bytes. A value holds at most ${MAX_DATA_VALUE_BYTES} bytes.`,
    }
  }
  if (current !== null && isDeepStrictEqual(current.value, value)) return { type: "unchanged", record: current }

  const record = { collection, key, version: (current?.version ?? 0) + 1, value, updatedAt: timestamp }
  const next = {
    records:
      current === null ? [...data.records, record] : data.records.map((each) => (each === current ? record : each)),
  }
  const bytes = fileBytes(next)
  if (bytes > MAX_DATA_BYTES) {
    return {
      type: "invalid",
      message: `The artifact's data would be ${bytes} bytes. It holds at most ${MAX_DATA_BYTES} bytes. Remove records you no longer need to make room.`,
    }
  }
  return { type: "changed", data: next, record }
}
