import { BookIcon, BrainIcon, CloseIcon, type IconComponent } from "@hinacode/icons"
import { useRef, useState } from "react"
import type { ThreadStatus } from "../../../shared/domain.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "../ui/dialog.tsx"
import { BotFile, type BotFileName, botFileTitles } from "./BotFileSection.tsx"

const notes: ReadonlyArray<{
  readonly path: BotFileName
  readonly icon: IconComponent
  readonly description: () => string
}> = [
  { path: "INSTRUCTIONS.md", icon: BookIcon, description: m.project_instructions_hint },
  { path: "MEMORY.md", icon: BrainIcon, description: m.project_memory_hint },
]

export function ProjectNotes({ root, status }: { root: string; status: ThreadStatus }) {
  const [open, setOpen] = useState<BotFileName | null>(null)
  const [shown, setShown] = useState<BotFileName>("INSTRUCTIONS.md")
  const popupRef = useRef<HTMLDivElement>(null)
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
        {notes.map(({ path, icon: Icon, description }) => (
          <button
            key={path}
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setShown(path)
              setOpen(path)
            }}
            className="flex min-w-0 flex-col items-start gap-1 rounded-lg border border-border p-3 text-start pressable outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="text-sm font-medium">{botFileTitles[path]()}</span>
            <span className="text-xs text-muted-foreground">{description()}</span>
          </button>
        ))}
      </div>
      <Dialog
        open={open !== null}
        onOpenChange={(next, { reason, cancel }) => {
          if (next) return
          const editor = popupRef.current?.querySelector("textarea")
          if (editor && (reason !== "close-press" || editor.readOnly)) {
            cancel()
            if (reason === "escape-key") editor.focus()
            return
          }
          setOpen(null)
        }}
      >
        <DialogContent ref={popupRef} showCloseButton={false} className="max-w-2xl p-6">
          <DialogTitle className="sr-only">{botFileTitles[shown]()}</DialogTitle>
          <BotFile
            key={shown}
            root={root}
            path={shown}
            status={status}
            close={
              <DialogClose
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={m.common_close()}
                    title={m.common_close()}
                    className="-me-1.5"
                  />
                }
              >
                <CloseIcon aria-hidden />
              </DialogClose>
            }
          />
        </DialogContent>
      </Dialog>
    </>
  )
}
