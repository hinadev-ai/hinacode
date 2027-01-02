import { Result, Schema } from "effect"
import { type SourceKind, sourceKind } from "./source.ts"

const Text = Schema.String.check(Schema.isMaxLength(20_000))
const Flag = Schema.Boolean
const Amount = Schema.Finite
const Cell = Schema.NullOr(Schema.Union([Text, Amount, Flag]))
const Rows = Schema.Array(Schema.Record(Schema.String, Cell)).check(Schema.isMaxLength(500))
const Value = Schema.Union([Text, Amount])
const Option = Schema.Union([Value, Schema.Struct({ value: Value, label: Schema.optionalKey(Text) })])
const Series = Schema.Union([Text, Schema.Struct({ key: Text, label: Schema.optionalKey(Text) })])
const Column = Schema.Union([
  Text,
  Schema.Struct({
    key: Text,
    label: Schema.optionalKey(Text),
    align: Schema.optionalKey(Schema.Literals(["start", "end"])),
  }),
])
const Ratio = Schema.Literals(["square", "video", "portrait"])

const FIELDS = {
  box: {
    direction: Schema.Literals(["column", "row"]),
    columns: Schema.Literals([1, 2, 3, 4]),
    gap: Schema.Literals(["none", "sm", "md", "lg"]),
    align: Schema.Literals(["start", "center", "end", "stretch"]),
    justify: Schema.Literals(["start", "center", "end", "between"]),
    surface: Flag,
    label: Text,
  },
  text: {
    variant: Schema.Literals(["body", "title", "label", "caption", "value"]),
    tone: Schema.Literals(["default", "muted", "success", "warning", "danger"]),
  },
  button: {
    variant: Schema.Literals(["primary", "secondary", "ghost", "danger"]),
    disabled: Flag,
    pressed: Flag,
    label: Text,
  },
  input: {
    label: Text,
    type: Schema.Literals(["text", "number", "search", "email", "date"]),
    value: Value,
    placeholder: Text,
    multiline: Flag,
    disabled: Flag,
    error: Text,
  },
  checkbox: { label: Text, checked: Flag, disabled: Flag },
  select: {
    label: Text,
    value: Value,
    options: Schema.Array(Option).check(Schema.isMaxLength(200)),
    disabled: Flag,
  },
  slider: { label: Text, value: Amount, min: Amount, max: Amount, step: Amount, unit: Text, disabled: Flag },
  image: { src: Text, alt: Text, ratio: Ratio },
  video: { src: Text, label: Text, poster: Text, captions: Text, ratio: Ratio },
  audio: { src: Text, label: Text },
  carousel: { label: Text, value: Amount },
  table: { label: Text, columns: Schema.Array(Column).check(Schema.isMaxLength(20)), rows: Rows },
  chart: {
    label: Text,
    type: Schema.Literals(["bar", "line"]),
    x: Text,
    series: Schema.Array(Series).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
    rows: Rows,
    unit: Text,
  },
} as const

const EVENTS = {
  box: [],
  text: [],
  button: ["onClick"],
  input: ["onChange"],
  checkbox: ["onChange"],
  select: ["onChange"],
  slider: ["onChange"],
  image: [],
  video: [],
  audio: [],
  carousel: ["onChange"],
  table: [],
  chart: [],
} as const satisfies Record<keyof typeof FIELDS, ReadonlyArray<string>>

const REQUIRED: Partial<Record<keyof typeof FIELDS, ReadonlyArray<string>>> = {
  input: ["label"],
  select: ["label", "options"],
  slider: ["label"],
  image: ["alt"],
  video: ["src", "label"],
  audio: ["src", "label"],
  carousel: ["label"],
  table: ["columns", "rows"],
  chart: ["x", "series", "rows"],
}

const SOURCES: Partial<Record<keyof typeof FIELDS, Readonly<Record<string, ReadonlyArray<SourceKind>>>>> = {
  image: { src: ["inline", "file", "remote"] },
  video: { src: ["file", "remote"], poster: ["inline", "file"], captions: ["file"] },
  audio: { src: ["file", "remote"] },
}

const HOLDS_ELEMENTS: ReadonlyArray<keyof typeof FIELDS> = ["box", "carousel"]

type Fields = typeof FIELDS
type TypeOf<Field> = Field extends { readonly Type: infer Type } ? Type : never
export type UiType = keyof Fields
export type UiEvent = "onClick" | "onChange"
export type UiElement = {
  [Type in UiType]: {
    readonly type: Type
    readonly id: string
    readonly props: { readonly [Prop in keyof Fields[Type]]?: TypeOf<Fields[Type][Prop]> }
    readonly events: ReadonlyArray<UiEvent>
    readonly text: string
    readonly children: ReadonlyArray<UiElement>
  }
}[UiType]

export interface UiView {
  readonly elements: ReadonlyArray<UiElement>
  readonly issues: ReadonlyArray<string>
  readonly size: number
}

export const UI_TYPES = Object.keys(FIELDS) as ReadonlyArray<UiType>

export const TOO_LARGE = "The interface is too large to show."

const MAX_SIZE = 6_000
const MAX_DEPTH = 40
const MAX_ISSUES = 20
const MAX_ISSUE_CHARS = 200
const CELL_SIZE = 1
const POINT_SIZE = 2
const CHARS_PER_SIZE = 20
const ELEMENT_SIZE = 3
const SIZES: Partial<Record<keyof typeof FIELDS, number>> = {
  button: 6,
  input: 12,
  checkbox: 12,
  select: 24,
  slider: 24,
  image: 60,
  video: 60,
  audio: 60,
  carousel: 24,
  table: 12,
  chart: 100,
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isUiType = (type: unknown): type is UiType => typeof type === "string" && Object.hasOwn(FIELDS, type)

const isCell = (value: unknown) => value === null || ["string", "number", "boolean"].includes(typeof value)

const withoutNested = (rows: unknown) =>
  Array.isArray(rows)
    ? rows.map((row: unknown) =>
        isRecord(row) ? Object.fromEntries(Object.entries(row).filter(([, cell]) => isCell(cell))) : row,
      )
    : rows

const isNumeric = (value: unknown) => typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))

const charsIn = (value: unknown): number =>
  typeof value === "string"
    ? value.length
    : typeof value === "object" && value !== null
      ? Object.values(value).reduce<number>((sum, own) => sum + charsIn(own), 0)
      : 0

const lengthOf = (value: unknown) => (Array.isArray(value) ? value.length : 0)

const sizeOf = (type: UiType, props: Record<string, unknown>, text: string) => {
  const { src: _src, poster: _poster, ...shown } = props
  const rows = lengthOf(props["rows"])
  return (
    (SIZES[type] ?? ELEMENT_SIZE) +
    lengthOf(props["options"]) * CELL_SIZE +
    rows * lengthOf(props["columns"]) * CELL_SIZE +
    rows * lengthOf(props["series"]) * POINT_SIZE +
    (text.length + charsIn(shown)) / CHARS_PER_SIZE
  )
}

const textOf = (children: ReadonlyArray<unknown>): string =>
  children
    .map((child) =>
      typeof child === "string"
        ? child
        : isRecord(child) && Array.isArray(child["children"])
          ? textOf(child["children"])
          : "",
    )
    .join("")

export const validate = (raw: unknown, literals: ReadonlySet<string> = new Set()): UiView => {
  const issues = new Set<string>()
  let count = 0
  let size = 0

  const grow = (by: number) => {
    size += by
    if (size > MAX_SIZE) throw new Error(TOO_LARGE)
  }

  const canLoad = (type: UiType, name: string, value: unknown) => {
    const kinds = SOURCES[type]?.[name]
    if (kinds === undefined || typeof value !== "string") return true
    const kind = sourceKind(value)
    return kind !== null && kinds.includes(kind) && (kind !== "remote" || literals.has(value))
  }

  const propsOf = (type: UiType, given: Record<string, unknown>) => {
    const fields: Record<string, Schema.Decoder<unknown>> = FIELDS[type]
    const props: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(given)) {
      if (!Object.hasOwn(fields, name)) {
        issues.add(`<${type}> has no "${name}" prop.`)
        continue
      }
      const field = fields[name]!
      const wantsNumber = field === Amount || name === "columns"
      const usable = name === "rows" ? withoutNested(value) : value
      const decoded = Schema.decodeUnknownResult(field)(wantsNumber && isNumeric(value) ? Number(value) : usable)
      if (Result.isSuccess(decoded) && canLoad(type, name, decoded.success)) props[name] = decoded.success
      else issues.add(`<${type}> cannot use this "${name}".`)
    }
    return props
  }

  const element = (value: unknown, depth: number): ReadonlyArray<UiElement> => {
    if (typeof value === "string") {
      if (value.trim() === "") return []
      grow(sizeOf("text", {}, value))
      return [{ type: "text", id: `text-${count++}`, props: {}, events: [], text: value, children: [] }]
    }
    if (!isRecord(value) || !Array.isArray(value["children"]) || typeof value["id"] !== "string") return []
    if (depth > MAX_DEPTH) throw new Error(TOO_LARGE)
    const given = isRecord(value["props"]) ? value["props"] : {}
    const children: ReadonlyArray<unknown> = value["children"]
    const known = isUiType(value["type"])
    const type = isUiType(value["type"]) ? value["type"] : "box"
    if (!known) issues.add(`There is no <${String(value["type"]).slice(0, 40)}> element.`)
    const handlers: ReadonlyArray<unknown> = Array.isArray(value["events"]) ? value["events"] : []
    const allowed: ReadonlyArray<UiEvent> = EVENTS[type]
    for (const handler of handlers)
      if (known && !allowed.some((event) => event === handler))
        issues.add(`<${type}> has no "${String(handler)}" event.`)
    const props = known ? propsOf(type, given) : {}
    const holdsElements = HOLDS_ELEMENTS.includes(type)
    const text = holdsElements ? "" : textOf(children)
    grow(sizeOf(type, props, text))
    for (const name of REQUIRED[type] ?? [])
      if (known && !Object.hasOwn(props, name) && !Object.hasOwn(given, name)) issues.add(`<${type}> needs "${name}".`)
    return [
      {
        type,
        id: value["id"],
        props,
        events: allowed.filter((event) => handlers.includes(event)),
        text,
        children: holdsElements ? children.flatMap((child) => element(child, depth + 1)) : [],
      } as UiElement,
    ]
  }

  const elements = Array.isArray(raw) ? raw.flatMap((value) => element(value, 0)) : []
  return {
    elements,
    issues: [...issues].slice(0, MAX_ISSUES).map((issue) => issue.slice(0, MAX_ISSUE_CHARS)),
    size: Math.ceil(size),
  }
}
