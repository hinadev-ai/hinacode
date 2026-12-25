import { CheckIcon } from "@hinacode/icons"
import { cn } from "cn"
import { type KeyboardEvent, useRef, useState } from "react"
import { PROJECT_ICON_IDS, type ProjectIconId, projectIconId } from "../../../shared/projectIcons.ts"
import { m } from "../../paraglide/messages.js"
import { ProjectMark } from "../ProjectMark.tsx"
import { Button } from "../ui/button.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx"

const COLUMNS = 8

const choices: ReadonlyArray<ProjectIconId | null> = [null, ...PROJECT_ICON_IDS]

const names: Record<ProjectIconId, () => string> = {
  code: m.project_icon_code,
  terminal: m.project_icon_terminal,
  branch: m.project_icon_branch,
  bug: m.project_icon_bug,
  package: m.project_icon_package,
  globe: m.project_icon_globe,
  layout: m.project_icon_layout,
  phone: m.project_icon_phone,
  tablet: m.project_icon_tablet,
  laptop: m.project_icon_laptop,
  computer: m.project_icon_computer,
  server: m.project_icon_server,
  cpu: m.project_icon_cpu,
  database: m.project_icon_database,
  plug: m.project_icon_plug,
  table: m.project_icon_table,
  chart: m.project_icon_chart,
  gauge: m.project_icon_gauge,
  flow: m.project_icon_flow,
  link: m.project_icon_link,
  search: m.project_icon_search,
  flask: m.project_icon_flask,
  brain: m.project_icon_brain,
  robot: m.project_icon_robot,
  palette: m.project_icon_palette,
  image: m.project_icon_image,
  camera: m.project_icon_camera,
  video: m.project_icon_video,
  headphones: m.project_icon_headphones,
  pencil: m.project_icon_pencil,
  book: m.project_icon_book,
  document: m.project_icon_document,
  translate: m.project_icon_translate,
  chat: m.project_icon_chat,
  megaphone: m.project_icon_megaphone,
  calendar: m.project_icon_calendar,
  tag: m.project_icon_tag,
  coin: m.project_icon_coin,
  cart: m.project_icon_cart,
  briefcase: m.project_icon_briefcase,
  game: m.project_icon_game,
  rocket: m.project_icon_rocket,
  heart: m.project_icon_heart,
  home: m.project_icon_home,
  shield: m.project_icon_shield,
  key: m.project_icon_key,
  tools: m.project_icon_tools,
}

const nameOf = (id: ProjectIconId | null) => (id === null ? m.project_icon_default() : names[id]())

const steps: Record<string, (index: number) => number> = {
  ArrowRight: (index) => index + 1,
  ArrowLeft: (index) => index - 1,
  ArrowDown: (index) => index + COLUMNS,
  ArrowUp: (index) => index - COLUMNS,
  Home: () => 0,
  End: () => choices.length - 1,
}

interface ProjectIconPickerProps {
  readonly icon: string | null | undefined
  readonly onChange: (icon: ProjectIconId | null) => void
  readonly className?: string
}

export function ProjectIconPicker({ icon, onChange, className }: ProjectIconPickerProps) {
  const [open, setOpen] = useState(false)
  const selected = projectIconId({ icon })
  const label = m.project_icon_change({ icon: nameOf(selected) })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline" size="icon" aria-label={label} title={label} className={className} />
        }
      >
        <ProjectMark project={{ icon }} className="size-5" />
      </PopoverTrigger>
      <IconGrid
        selected={selected}
        onChoose={(next) => {
          setOpen(false)
          if (next !== (icon ?? null)) onChange(next)
        }}
      />
    </Popover>
  )
}

function IconGrid({
  selected,
  onChoose,
}: {
  selected: ProjectIconId | null
  onChoose: (icon: ProjectIconId | null) => void
}) {
  const listRef = useRef<HTMLFieldSetElement>(null)

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = steps[event.key]
    if (step === undefined) return
    const options = [...(listRef.current?.querySelectorAll<HTMLElement>("button") ?? [])]
    const index = options.indexOf(event.currentTarget)
    event.preventDefault()
    options[step(index)]?.focus()
  }

  return (
    <PopoverContent
      align="start"
      aria-label={m.project_icon_label()}
      className="max-h-(--available-height) w-auto overflow-y-auto p-2"
      initialFocus={() => listRef.current?.querySelector<HTMLElement>("[aria-pressed=true]") ?? true}
    >
      <fieldset ref={listRef} aria-label={m.project_icon_label()} className="grid grid-cols-8 gap-1">
        {choices.map((id) => {
          const isSelected = id === selected
          return (
            <button
              key={id ?? "default"}
              type="button"
              aria-pressed={isSelected}
              aria-label={nameOf(id)}
              title={nameOf(id)}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onChoose(id)}
              onKeyDown={onKeyDown}
              className={cn(
                "relative grid size-8 place-items-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                isSelected ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ProjectMark project={{ icon: id }} className="size-4.5" />
              {isSelected && (
                <span className="absolute -end-0.5 -bottom-0.5 grid size-3.5 place-items-center rounded-full bg-primary text-primary-foreground">
                  <CheckIcon aria-hidden className="size-2.5" />
                </span>
              )}
            </button>
          )
        })}
      </fieldset>
    </PopoverContent>
  )
}
