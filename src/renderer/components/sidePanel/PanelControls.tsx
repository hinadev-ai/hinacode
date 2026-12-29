import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { FullscreenExitIcon, FullscreenIcon, SidebarFillIcon } from "@hinacode/icons"
import { type RefObject, useEffect } from "react"
import { useKeymap } from "../../keybindings/useKeybindings.ts"
import { m } from "../../paraglide/messages.js"
import { type SidePanelViewId, useUi } from "../../stores/ui.ts"
import { ChordKeys } from "../ChordKeys.tsx"
import { Button } from "../ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx"

export const returnFocusToComposer = (panel: HTMLElement | null) => () => {
  if (panel?.contains(document.activeElement)) useUi.getState().requestComposerFocus()
}

export function useViewFocus(viewId: SidePanelViewId, ref: RefObject<HTMLElement | null>) {
  const focusRequest = useUi((state) => state.viewFocusRequest)
  useEffect(() => {
    if (focusRequest === null || focusRequest !== viewId || viewId === "files" || viewId === "sidechat") return
    useUi.getState().clearViewFocusRequest()
    ref.current?.focus()
  }, [focusRequest, viewId, ref])
}

export function PanelControls({ compact, expanded }: { compact: boolean; expanded: boolean }) {
  const toggleSidePanel = useUi((state) => state.toggleSidePanel)
  const toggleExpanded = useUi((state) => state.toggleSidePanelExpanded)
  return (
    <div className="flex shrink-0 items-center">
      {!compact && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expanded ? m.panel_restore() : m.panel_expand()}
          title={expanded ? m.panel_restore() : m.panel_expand()}
          aria-pressed={expanded}
          onClick={toggleExpanded}
        >
          {expanded ? <FullscreenExitIcon aria-hidden /> : <FullscreenIcon aria-hidden />}
        </Button>
      )}
      <PanelToggle expanded onToggle={toggleSidePanel} closeDialog={compact} />
    </div>
  )
}

export function PanelToggle({
  expanded,
  onToggle,
  buttonRef,
  closeDialog = false,
  className,
}: {
  expanded: boolean
  onToggle: () => void
  buttonRef?: RefObject<HTMLButtonElement | null>
  closeDialog?: boolean
  className?: string
}) {
  const chord = useKeymap()["sidePanel.toggle"]
  const label = expanded ? m.panel_hide() : m.panel_show()
  const button = (
    <Button
      ref={buttonRef}
      variant="ghost"
      size="icon-sm"
      className={className}
      aria-label={label}
      aria-expanded={expanded}
      onClick={closeDialog ? undefined : onToggle}
    >
      <SidebarFillIcon aria-hidden className="-scale-x-100" />
    </Button>
  )
  const trigger = closeDialog ? <DialogPrimitive.Close render={button} /> : button
  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipContent side="bottom">
        {label}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}
