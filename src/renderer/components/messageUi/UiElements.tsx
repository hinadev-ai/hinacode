import type { UiElement, UiEvent, UiPayload, UiType } from "@hinacode/message-ui"
import { cva } from "class-variance-authority"
import { cn } from "cn"
import { createContext, lazy, Suspense, use, useId, useState } from "react"
import { parseChart } from "../../../shared/documentChart.ts"
import { m } from "../../paraglide/messages.js"
import { chartLane } from "../documentEditor/chartLanes.ts"
import { Button } from "../ui/button.tsx"
import { Checkbox } from "../ui/checkbox.tsx"
import { Input } from "../ui/input.tsx"
import { Label } from "../ui/label.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { Slider } from "../ui/slider.tsx"
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { Carousel } from "./UiCarousel.tsx"
import { ImageView, PlayerView } from "./UiMedia.tsx"

const ChartPlot = lazy(() => import("../documentEditor/ChartPlot.tsx"))

export interface UiActions {
  readonly acked: number
  readonly send: (id: string, event: UiEvent, payload: UiPayload) => number
}

export const UiActionsContext = createContext<UiActions>({ acked: 0, send: () => 0 })

type ElementOf<Type extends UiType> = Extract<UiElement, { readonly type: Type }>

const useControl = <Value,>(element: UiElement, given: Value | undefined, fallback: Value) => {
  const { acked, send } = use(UiActionsContext)
  const [draft, setDraft] = useState<{ readonly value: Value; readonly seq: number } | null>(null)
  const listens = element.events.includes("onChange")
  const waiting = draft !== null && (draft.seq > acked || !listens || given === undefined)
  const change = (value: Value, payload: UiPayload) =>
    setDraft({ value, seq: listens ? send(element.id, "onChange", payload) : 0 })
  return [waiting ? draft.value : (given ?? fallback), change] as const
}

const InRow = createContext(false)

const boxVariants = cva("min-w-0", {
  variants: {
    layout: { column: "flex flex-col", row: "flex flex-row flex-wrap", grid: "grid grid-cols-1" },
    columns: {
      1: "",
      2: "@xs:grid-cols-2",
      3: "@xs:grid-cols-2 @lg:grid-cols-3",
      4: "@xs:grid-cols-2 @xl:grid-cols-4",
    },
    gap: { none: "gap-0", sm: "gap-1.5", md: "gap-3", lg: "gap-5" },
    align: { start: "items-start", center: "items-center", end: "items-end", stretch: "items-stretch" },
    justify: { start: "justify-start", center: "justify-center", end: "justify-end", between: "justify-between" },
    surface: { true: "rounded-lg bg-muted/60 p-3", false: "" },
  },
})

function BoxView({ element }: { element: ElementOf<"box"> }) {
  const { direction = "column", columns, gap = "md", align, justify = "start", surface = false, label } = element.props
  const labelId = useId()
  const grid = columns !== undefined && columns > 1
  const box = (
    <div
      role={label === undefined ? undefined : "group"}
      aria-labelledby={label === undefined ? undefined : labelId}
      className={boxVariants({
        layout: grid ? "grid" : direction,
        columns: grid ? columns : undefined,
        gap,
        align: align ?? (direction === "row" && !grid ? "center" : "stretch"),
        justify: grid ? undefined : justify,
        surface,
      })}
    >
      {label !== undefined && (
        <p id={labelId} className={cn("text-sm font-medium wrap-anywhere", grid && "col-span-full")}>
          {label}
        </p>
      )}
      <InRow value={direction === "row" && !grid}>
        <UiElements elements={element.children} />
      </InRow>
    </div>
  )
  return grid ? <div className="@container min-w-0">{box}</div> : box
}

const textVariants = cva("min-w-0 wrap-anywhere whitespace-pre-line", {
  variants: {
    variant: {
      body: "text-sm",
      title: "text-base font-semibold text-balance",
      label: "text-sm font-medium",
      caption: "text-xs text-muted-foreground",
      value: "text-2xl font-semibold tracking-tight tabular-nums",
    },
    tone: {
      default: "",
      muted: "text-muted-foreground",
      success: "text-success",
      warning: "text-attention",
      danger: "text-destructive",
    },
  },
})

function TextView({ element }: { element: ElementOf<"text"> }) {
  const { variant = "body", tone = "default" } = element.props
  const className = cn(textVariants({ variant, tone }))
  return variant === "title" ? (
    <h4 className={cn(className, "m-0!")}>{element.text}</h4>
  ) : (
    <p className={className}>{element.text}</p>
  )
}

const BUTTON_VARIANTS = { primary: "default", secondary: "outline", ghost: "ghost", danger: "destructive" } as const

function ButtonView({ element }: { element: ElementOf<"button"> }) {
  const { send } = use(UiActionsContext)
  const { variant = "secondary", disabled = false, pressed, label } = element.props
  return (
    <Button
      variant={pressed === undefined ? BUTTON_VARIANTS[variant] : "outline"}
      aria-pressed={pressed}
      aria-label={element.text === "" ? undefined : label}
      disabled={disabled}
      className="h-auto min-h-8 max-w-full self-start py-1 text-start wrap-anywhere whitespace-normal aria-pressed:border-foreground aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
      onClick={() => {
        if (element.events.includes("onClick")) send(element.id, "onClick", {})
      }}
    >
      {element.text || label}
    </Button>
  )
}

const useFieldClass = () => cn("flex min-w-0 flex-col gap-1.5", use(InRow) && "flex-1 basis-40")

function InputView({ element }: { element: ElementOf<"input"> }) {
  const field = useFieldClass()
  const id = useId()
  const { label, type = "text", value: given, placeholder, multiline = false, disabled = false, error } = element.props
  const [value, change] = useControl<string | number>(element, given, "")
  const [startedAsNumber] = useState(typeof given === "number")
  const [typed, setTyped] = useState("")
  const onChange = (text: string) => {
    setTyped(text)
    const next =
      type === "number" && (startedAsNumber || typeof given === "number") && text !== "" ? Number(text) : text
    change(next, { value: next })
  }
  const shared = {
    id,
    value: typeof value === "number" && typed !== "" && Number(typed) === value ? typed : String(value),
    placeholder,
    disabled,
    "aria-invalid": error === undefined ? undefined : true,
    "aria-describedby": error === undefined ? undefined : `${id}-error`,
  }
  return (
    <div className={field}>
      <Label htmlFor={id}>{label ?? placeholder}</Label>
      {multiline ? (
        <Textarea {...shared} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input {...shared} type={type} onChange={(event) => onChange(event.target.value)} />
      )}
      {error !== undefined && (
        <p id={`${id}-error`} className="text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function CheckboxView({ element }: { element: ElementOf<"checkbox"> }) {
  const id = useId()
  const [checked, change] = useControl(element, element.props.checked, false)
  return (
    <div className="flex min-w-0 items-start gap-2">
      <Checkbox
        aria-labelledby={id}
        checked={checked}
        disabled={element.props.disabled}
        className="mt-0.5"
        onCheckedChange={(next) => change(next, { checked: next, value: next ? "on" : "" })}
      />
      <span id={id} className="min-w-0 text-sm wrap-anywhere">
        {element.props.label ?? element.text}
      </span>
    </div>
  )
}

function SelectView({ element }: { element: ElementOf<"select"> }) {
  const field = useFieldClass()
  const id = useId()
  const { label, options = [], disabled } = element.props
  const items = options.map((option) =>
    typeof option === "object"
      ? { value: String(option.value), given: option.value, label: option.label ?? String(option.value) }
      : { value: String(option), given: option, label: String(option) },
  )
  const [value, change] = useControl<string | number | null>(element, element.props.value, items[0]?.given ?? null)
  return (
    <div className={field}>
      <span id={id} className="text-sm leading-none font-medium">
        {label}
      </span>
      <Select
        items={items}
        value={value === null ? null : String(value)}
        disabled={disabled}
        onValueChange={(next) => {
          const picked = items.find((item) => item.value === next)
          if (picked !== undefined) change(picked.given, { value: picked.given })
        }}
      >
        <SelectTrigger aria-labelledby={id} className="w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

const isFormattable = (amount: number) => Number(amount.toFixed(100)) === amount

function SliderView({ element }: { element: ElementOf<"slider"> }) {
  const field = useFieldClass()
  const id = useId()
  const { label, min: givenMin = 0, max: givenMax = 100, unit = "", disabled } = element.props
  const min = isFormattable(givenMin) ? givenMin : 0
  const defaultStep = givenMax > min ? Math.min(1, givenMax - min) : 1
  const { step: givenStep = defaultStep } = element.props
  const step = [givenStep, defaultStep].find((amount) => amount > 0 && isFormattable(amount)) ?? 1
  const [value, change] = useControl(element, element.props.value, min)
  const shown = `${value}${unit}`
  return (
    <div className={cn(field, "gap-2")}>
      <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
        <span id={id} className="min-w-0 font-medium wrap-anywhere">
          {label}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{shown}</span>
      </div>
      <Slider
        aria-labelledby={id}
        value={value}
        min={min}
        max={givenMax > min ? givenMax : min + step}
        step={step}
        disabled={disabled}
        getAriaValueText={() => shown}
        className="py-1.5"
        onValueChange={(next) => change(next, { value: next })}
      />
    </div>
  )
}

function CarouselView({ element }: { element: ElementOf<"carousel"> }) {
  const [value, change] = useControl(element, element.props.value, 0)
  return (
    <Carousel
      label={element.props.label ?? m.message_ui_carousel()}
      value={value}
      onChange={(index) => change(index, { value: index })}
      slides={element.children.map((child) => ({
        key: `${child.type} ${child.id}`,
        content: <ElementView element={child} />,
      }))}
    />
  )
}

const cellText = (value: string | number | boolean | null | undefined) =>
  value === null || value === undefined ? "–" : String(value)

function TableView({ element }: { element: ElementOf<"table"> }) {
  const { label, columns = [], rows = [] } = element.props
  const heads = columns.map((column) => (typeof column === "string" ? { key: column } : column))
  const aligned = heads.map((head) => {
    const align =
      head.align ?? (rows.length > 0 && rows.every((row) => typeof row[head.key] === "number") ? "end" : "start")
    return { ...head, className: align === "end" ? "text-end tabular-nums" : "text-start" }
  })
  return (
    <section
      aria-label={label ?? m.message_ui_table()}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroller needs focus to scroll from the keyboard.
      tabIndex={0}
      className="min-w-0 overflow-x-auto rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <table aria-label={label} className="w-full text-sm">
        <TableHeader>
          <TableRow>
            {aligned.map((head) => (
              <TableHead key={head.key} scope="col" className={head.className}>
                {head.label ?? head.key}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={Math.max(heads.length, 1)} className="text-muted-foreground">
                {m.message_ui_no_rows()}
              </TableCell>
            </TableRow>
          )}
          {rows.map((row, index) => (
            <TableRow key={index}>
              {aligned.map((head) => (
                <TableCell key={head.key} className={cn("max-w-64 wrap-anywhere whitespace-normal", head.className)}>
                  {cellText(row[head.key])}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </table>
    </section>
  )
}

function ChartView({ element }: { element: ElementOf<"chart"> }) {
  const { label, type = "bar", x = "", series = [], rows = [], unit } = element.props
  const plotted = [x, ...series.map((entry) => (typeof entry === "string" ? entry : entry.key))]
  const prefixed = unit !== undefined && /^\p{Sc}/u.test(unit)
  const parsed = parseChart(
    // oxlint-disable-next-line hinacode/no-json-stringify-in-render -- chart element serializes props into chart parser input
    JSON.stringify({
      type,
      x,
      rows: rows.map((row) =>
        Object.fromEntries(
          plotted.filter((key) => typeof row[key] !== "boolean").map((key) => [key, row[key] ?? null]),
        ),
      ),
      series: series.map((entry) => (typeof entry === "string" ? { key: entry } : entry)),
      ...(label === undefined ? {} : { title: label }),
      ...(unit === undefined ? {} : { unit: prefixed ? { prefix: unit } : { suffix: unit } }),
    }),
  )
  if (!parsed.ok) return <p className="text-xs wrap-anywhere text-muted-foreground">{m.message_ui_no_chart()}</p>
  return (
    <figure className="relative flex min-w-0 flex-col gap-2">
      {label !== undefined && <figcaption className="text-sm font-medium wrap-anywhere">{label}</figcaption>}
      {parsed.chart.labels.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {parsed.chart.labels.map((name, index) => (
            <li key={name} className="flex items-center gap-1.5">
              <span aria-hidden className="size-2.5 rounded-xs" style={{ background: `var(${chartLane(index)})` }} />
              {name}
            </li>
          ))}
        </ul>
      )}
      <Suspense fallback={<div className="h-60 rounded-md bg-muted" />}>
        <ChartPlot chart={parsed.chart} />
      </Suspense>
      <table className="sr-only">
        <thead>
          <tr>
            {[x, ...parsed.chart.labels].map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {[x, ...parsed.chart.spec.series.map(({ key }) => key)].map((key) => (
                <td key={key}>{cellText(row[key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

function ElementView({ element }: { element: UiElement }) {
  switch (element.type) {
    case "box":
      return <BoxView element={element} />
    case "text":
      return <TextView element={element} />
    case "button":
      return <ButtonView element={element} />
    case "input":
      return <InputView element={element} />
    case "checkbox":
      return <CheckboxView element={element} />
    case "select":
      return <SelectView element={element} />
    case "slider":
      return <SliderView element={element} />
    case "image":
      return <ImageView element={element} />
    case "video":
    case "audio":
      return <PlayerView element={element} />
    case "carousel":
      return <CarouselView element={element} />
    case "table":
      return <TableView element={element} />
    case "chart":
      return <ChartView element={element} />
  }
}

export function UiElements({ elements }: { elements: ReadonlyArray<UiElement> }) {
  return elements.map((element) => <ElementView key={`${element.type} ${element.id}`} element={element} />)
}
