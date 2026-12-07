import { useState } from "react"
import { conjunctionFormat } from "../../lib/toolCall.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { selectThreadTabs, usePanelTabs } from "../../stores/panelTabs.ts"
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
import { confirmClose, surfaceDirty, surfaceLabel } from "./surfaces.ts"

export function CloseTabsDialog({ threadId }: { threadId: string }) {
  const request = usePanelTabs((state) => (state.closeRequest?.threadId === threadId ? state.closeRequest : null))
  const { tabs } = usePanelTabs(selectThreadTabs(threadId))
  const names =
    request === null
      ? null
      : tabs.filter((surface) => request.ids.includes(surface.id) && surfaceDirty(surface)).map(surfaceLabel)
  const [shownNames, setShownNames] = useState(names)
  if (names !== null && names.join("\0") !== shownNames?.join("\0")) setShownNames(names)

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => !open && usePanelTabs.getState().setCloseRequest(null)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {m.viewer_discard_title({ names: conjunctionFormat(getLocale()).format(shownNames ?? []) })}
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
