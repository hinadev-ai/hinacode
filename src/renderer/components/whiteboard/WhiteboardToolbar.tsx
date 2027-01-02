import type { ReactNode } from "react"
import {
  RiArtboard2Line,
  RiCursorLine,
  RiEraserLine,
  RiHand,
  RiImageAddLine,
  RiLockLine,
  RiLockUnlockLine,
  RiPaletteLine,
  RiPencilLine,
  RiText,
} from "react-icons/ri"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Kbd } from "../ui/kbd.tsx"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip.tsx"
import type { ToolType } from "./engine/types.ts"

const RectSvg = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-3.5" aria-hidden>
    <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
  </svg>
)

const DiamondSvg = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-3.5" aria-hidden>
    <path d="M8 2L14 8L8 14L2 8Z" strokeLinejoin="round" />
  </svg>
)

const EllipseSvg = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-3.5" aria-hidden>
    <ellipse cx="8" cy="8" rx="6" ry="4.5" />
  </svg>
)

const ArrowSvg = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-3.5" aria-hidden>
    <path d="M3 13L13 3M13 3H7.5M13 3V8.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const LineSvg = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-3.5" aria-hidden>
    <path d="M3 13L13 3" strokeLinecap="round" />
  </svg>
)

type ToolItem = {
  readonly id: ToolType
  readonly label: () => string
  readonly shortcut?: string
  readonly icon: ReactNode
}

const TOOLS: readonly ToolItem[] = [
  {
    id: "hand",
    label: () => m.whiteboard_tool_hand(),
    shortcut: "H",
    icon: <RiHand className="size-3.5" aria-hidden />,
  },
  {
    id: "selection",
    label: () => m.whiteboard_tool_selection(),
    shortcut: "V",
    icon: <RiCursorLine className="size-3.5" aria-hidden />,
  },
  { id: "rectangle", label: () => m.whiteboard_tool_rectangle(), shortcut: "R", icon: <RectSvg /> },
  { id: "diamond", label: () => m.whiteboard_tool_diamond(), shortcut: "D", icon: <DiamondSvg /> },
  { id: "ellipse", label: () => m.whiteboard_tool_ellipse(), shortcut: "O", icon: <EllipseSvg /> },
  { id: "arrow", label: () => m.whiteboard_tool_arrow(), shortcut: "A", icon: <ArrowSvg /> },
  { id: "line", label: () => m.whiteboard_tool_line(), shortcut: "L", icon: <LineSvg /> },
  {
    id: "freedraw",
    label: () => m.whiteboard_tool_freedraw(),
    shortcut: "P",
    icon: <RiPencilLine className="size-3.5" aria-hidden />,
  },
  {
    id: "text",
    label: () => m.whiteboard_tool_text(),
    shortcut: "T",
    icon: <RiText className="size-3.5" aria-hidden />,
  },
  {
    id: "frame",
    label: () => m.whiteboard_tool_frame(),
    shortcut: "F",
    icon: <RiArtboard2Line className="size-3.5" aria-hidden />,
  },
  { id: "image", label: () => m.whiteboard_tool_image(), icon: <RiImageAddLine className="size-3.5" aria-hidden /> },
  {
    id: "eraser",
    label: () => m.whiteboard_tool_eraser(),
    shortcut: "E",
    icon: <RiEraserLine className="size-3.5" aria-hidden />,
  },
]

export function WhiteboardToolbar({
  activeTool,
  toolLocked,
  styleOpen,
  onSelectTool,
  onToggleLock,
  onToggleStyle,
}: {
  readonly activeTool: ToolType
  readonly toolLocked: boolean
  readonly styleOpen: boolean
  readonly onSelectTool: (tool: ToolType) => void
  readonly onToggleLock: () => void
  readonly onToggleStyle: () => void
}) {
  return (
    <TooltipProvider delay={350}>
      <div
        role="toolbar"
        aria-label={m.whiteboard_toolbar()}
        className="pointer-events-auto flex max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-0.5 rounded-xl border border-border bg-popover/95 p-1 shadow-sm backdrop-blur-md"
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.whiteboard_style_toggle()}
                aria-pressed={styleOpen}
                className={cn("@lg:size-7", styleOpen && "bg-primary/15 text-primary hover:bg-primary/20")}
                action={onToggleStyle}
              >
                <RiPaletteLine className="size-3.5" aria-hidden />
              </Button>
            }
          />
          <TooltipContent side="bottom">{m.whiteboard_style_toggle()}</TooltipContent>
        </Tooltip>

        <div className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />

        {TOOLS.map((tool) => {
          const active = activeTool === tool.id
          return (
            <Tooltip key={tool.id}>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    data-testid={`whiteboard-tool-${tool.id}`}
                    aria-label={tool.label()}
                    aria-pressed={active}
                    className={cn("@lg:size-7", active && "bg-primary/15 text-primary hover:bg-primary/20")}
                    action={() => onSelectTool(tool.id)}
                  >
                    {tool.icon}
                  </Button>
                }
              />
              <TooltipContent side="bottom">
                <span>{tool.label()}</span>
                {tool.shortcut !== undefined && <Kbd>{tool.shortcut}</Kbd>}
              </TooltipContent>
            </Tooltip>
          )
        })}

        <div className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />

        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.whiteboard_tool_lock()}
                aria-pressed={toolLocked}
                className={cn("@lg:size-7", toolLocked && "bg-primary/15 text-primary hover:bg-primary/20")}
                action={onToggleLock}
              >
                {toolLocked ? (
                  <RiLockLine className="size-3.5" aria-hidden />
                ) : (
                  <RiLockUnlockLine className="size-3.5" aria-hidden />
                )}
              </Button>
            }
          />
          <TooltipContent side="bottom">{m.whiteboard_tool_lock()}</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  )
}
