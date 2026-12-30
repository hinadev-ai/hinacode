import { useState } from "react"
import { conjunctionFormat } from "../../lib/toolCall.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { NO_TABS, usePanelTabs } from "../../stores/panelTabs.ts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog.tsx"
import { confirmClose, sidePanelFocusTarget, surfaceDirty, surfaceLabel } from "./surfaces.ts"

export function CloseTabsDialog() {
  const request = usePanelTabs((state) => state.closeRequest)
  const { tabs } = usePanelTabs((state) =>
    state.closeRequest === null ? NO_TABS : (state.threads[state.closeRequest.threadId] ?? NO_TABS),
  )
  const names =
    request === null
      ? null
      : tabs.filter((surface) => request.ids.includes(surface.id) && surfaceDirty(surface)).map(surfaceLabel)
  const [shown, setShown] = useState({ request, names })
  if (request !== null && (request !== shown.request || names?.join("\0") !== shown.names?.join("\0"))) {
    // oxlint-disable-next-line hinacode/no-render-set-state -- preserves last dialog content during close animation
    setShown({ request, names })
  }

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => !open && usePanelTabs.getState().setCloseRequest(null)}
    >
      <AlertDialogContent finalFocus={() => (shown.request?.fromPanel ? sidePanelFocusTarget() : true)}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {m.viewer_discard_title({ names: conjunctionFormat(getLocale()).format(shown.names ?? []) })}
          </AlertDialogTitle>
          <AlertDialogDescription>{m.viewer_discard_body()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={confirmClose}>
            {m.viewer_discard()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
