import {
  RiArrowGoBackLine,
  RiArrowGoForwardLine,
  RiDownload2Line,
  RiFocus3Line,
  RiGridLine,
  RiZoomInLine,
  RiZoomOutLine,
} from "react-icons/ri"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip.tsx"

export function WhiteboardBottomControls({
  zoom,
  canUndo,
  canRedo,
  gridEnabled,
  hasSelection,
  onUndo,
  onRedo,
  onZoomOut,
  onZoomIn,
  onResetZoom,
  onFitView,
  onToggleGrid,
  onExportPng,
  onExportSvg,
}: {
  readonly zoom: number
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly gridEnabled: boolean
  readonly hasSelection: boolean
  readonly onUndo: () => void
  readonly onRedo: () => void
  readonly onZoomOut: () => void
  readonly onZoomIn: () => void
  readonly onResetZoom: () => void
  readonly onFitView: () => void
  readonly onToggleGrid: () => void
  readonly onExportPng: (selectionOnly: boolean) => Promise<void>
  readonly onExportSvg: (selectionOnly: boolean) => void
}) {
  const percent = `${Math.round(zoom * 100)}%`

  return (
    <TooltipProvider delay={350}>
      <div className="pointer-events-auto flex items-center gap-1.5">
        <div className="flex items-center gap-0.5 rounded-lg border border-border bg-popover/95 p-0.5 shadow-sm backdrop-blur-md">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.whiteboard_undo()}
                  disabled={!canUndo}
                  action={onUndo}
                >
                  <RiArrowGoBackLine className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_undo()}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.whiteboard_redo()}
                  disabled={!canRedo}
                  action={onRedo}
                >
                  <RiArrowGoForwardLine className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_redo()}</TooltipContent>
          </Tooltip>
        </div>

        <div className="flex items-center gap-0.5 rounded-lg border border-border bg-popover/95 p-0.5 shadow-sm backdrop-blur-md">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={m.whiteboard_zoom_out()} action={onZoomOut}>
                  <RiZoomOutLine className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_zoom_out()}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={m.whiteboard_zoom_reset()}
                  className="min-w-11 px-1.5 font-mono text-2xs tabular-nums"
                  action={onResetZoom}
                >
                  {percent}
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_zoom_reset()}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={m.whiteboard_zoom_in()} action={onZoomIn}>
                  <RiZoomInLine className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_zoom_in()}</TooltipContent>
          </Tooltip>

          <div className="mx-0.5 h-3.5 w-px bg-border" aria-hidden />

          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={m.whiteboard_fit_view()} action={onFitView}>
                  <RiFocus3Line className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_fit_view()}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.whiteboard_toggle_grid()}
                  aria-pressed={gridEnabled}
                  className={cn(gridEnabled && "bg-primary/15 text-primary hover:bg-primary/20")}
                  action={onToggleGrid}
                >
                  <RiGridLine className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <TooltipContent side="top">{m.whiteboard_toggle_grid()}</TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={m.whiteboard_export()}>
                  <RiDownload2Line className="size-3.5" aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent side="top" align="start">
              <DropdownMenuItem onClick={() => void onExportPng(false)}>{m.whiteboard_export_png()}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportSvg(false)}>{m.whiteboard_export_svg()}</DropdownMenuItem>
              {hasSelection && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => void onExportPng(true)}>
                    {m.whiteboard_export_selection_png()}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onExportSvg(true)}>
                    {m.whiteboard_export_selection_svg()}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </TooltipProvider>
  )
}
