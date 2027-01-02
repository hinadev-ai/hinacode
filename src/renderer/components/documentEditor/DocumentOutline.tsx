import { type Editor, useEditorState } from "@tiptap/react"
import { cn } from "cn"
import { m } from "../../paraglide/messages.js"

interface Heading {
  readonly text: string
  readonly level: number
}

const headingsOf = (editor: Editor): ReadonlyArray<Heading & { readonly position: number }> => {
  const headings: Array<Heading & { readonly position: number }> = []
  editor.state.doc.descendants((node, position) => {
    if (node.type.name !== "heading") return
    const text = node.textContent.trim()
    if (text !== "") headings.push({ text, level: Number(node.attrs["level"]), position })
  })
  return headings
}

const show = (editor: Editor, index: number) => {
  const position = headingsOf(editor)[index]?.position
  if (position === undefined) return
  editor.commands.setTextSelection(position + 1)
  const heading = editor.view.nodeDOM(position)
  if (heading instanceof HTMLElement) heading.scrollIntoView({ block: "start" })
}

const indent = ["", "ps-2", "ps-5", "ps-8"]

export function DocumentOutline({ editor }: { editor: Editor }) {
  const headings = useEditorState({
    editor,
    selector: ({ editor: current }) => headingsOf(current).map(({ text, level }): Heading => ({ text, level })),
  })
  if (headings.length < 2) return null
  const top = Math.min(...headings.map(({ level }) => level))
  return (
    <nav
      aria-label={m.documents_outline()}
      className="hidden w-48 shrink-0 overflow-y-auto border-e border-border px-2 py-3 @3xl:block"
    >
      <ul className="flex flex-col">
        {headings.map(({ text, level }, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- headings can repeat their text, and only their order tells them apart
          <li key={index}>
            <button
              type="button"
              title={text}
              onClick={() => show(editor, index)}
              className={cn(
                "block w-full rounded-md py-1 pe-2 text-start text-xs text-muted-foreground transition-colors duration-150 ease-out outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                indent[Math.min(level - top + 1, 3)],
              )}
            >
              <span dir="auto" className="line-clamp-2 wrap-anywhere">
                {text}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}
